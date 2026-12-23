import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { constants } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { createPlacementRelayNamespace, hashRelayToken } from '../src/lookup/backfill-relay.js';

const READY_TIMEOUT_MS = 90_000;
const STOP_TIMEOUT_MS = 10_000;
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const serviceRoot = path.resolve(import.meta.dirname, '..');

/** Settings of one relay run. */
export interface PlacementRelayOptions {
  workerName: string;
  lookupWorkerName: string;
  compatibilityDate: string;
  compatibilityFlags: string[];
}

/**
 * Runs the placement relay through `wrangler dev --remote`, bound to the
 * environment's deployed lookup Durable Object and listening on loopback only.
 * Wrangler receives only the hash of the run's token. `stop` ends Wrangler and
 * removes its config file, and so does a SIGINT, SIGTERM or SIGHUP, after
 * which the process exits.
 */
export async function startPlacementRelay(options: PlacementRelayOptions) {
  const token = randomBytes(32).toString('hex');
  const port = await findFreePort();
  const configDir = path.join(serviceRoot, '.wrangler');
  const configPath = path.join(configDir, `placement-relay-${process.pid}.json`);
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    configPath,
    JSON.stringify({
      name: options.workerName,
      main: '../src/lookup/backfill-relay.ts',
      compatibility_date: options.compatibilityDate,
      compatibility_flags: options.compatibilityFlags,
      vars: { PLACEMENT_RELAY_TOKEN_SHA256: hashRelayToken(token) },
      durable_objects: {
        bindings: [
          {
            name: 'AUTHFN_REGION_LOOKUP',
            class_name: 'AuthFnRegionLookupDurableObject',
            script_name: options.lookupWorkerName
          }
        ]
      }
    }),
    { mode: 0o600, flag: 'wx' }
  );

  const wrangler = createRequire(import.meta.url).resolve('wrangler/bin/wrangler.js');
  const child = spawn(
    process.execPath,
    [wrangler, 'dev', '--config', configPath, '--remote', '--ip', '127.0.0.1', '--port', String(port)],
    { cwd: serviceRoot, stdio: ['ignore', 'ignore', 'inherit'] }
  );
  let stopping: Promise<void> | undefined;
  const stop = () => {
    stopping ??= stopChild(child).finally(() => {
      rmSync(configPath, { force: true });
      for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
    });
    return stopping;
  };
  const onSignal = (signal: NodeJS.Signals) => {
    void stop().finally(() => process.exit(128 + constants.signals[signal]));
  };
  for (const signal of STOP_SIGNALS) process.on(signal, onSignal);

  const origin = `http://127.0.0.1:${port}`;
  try {
    await waitUntilReady(child, origin, token);
  } catch (error) {
    await stop();
    throw error;
  }
  return { namespace: createPlacementRelayNamespace(origin, token), stop };
}

async function waitUntilReady(child: ChildProcess, origin: string, token: string): Promise<void> {
  const failure: { error?: Error } = {};
  child.once('error', (error) => {
    failure.error = error;
  });
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (failure.error) {
      throw failure.error;
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error('wrangler dev stopped before the placement relay was ready');
    }
    const ready = await fetch(origin, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000)
    }).then(
      (response) => response.status === 204,
      () => false
    );
    if (ready) {
      return;
    }
    await delay(500);
  }
  throw new Error(`The placement relay was not ready after ${READY_TIMEOUT_MS / 1000} s`);
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  const stopped = await Promise.race([exited.then(() => true), delay(STOP_TIMEOUT_MS, false, { ref: false })]);
  if (!stopped) {
    child.kill('SIGKILL');
    await exited;
  }
}

async function findFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === 'string') {
    throw new Error('Could not reserve a loopback port for the placement relay');
  }
  return address.port;
}
