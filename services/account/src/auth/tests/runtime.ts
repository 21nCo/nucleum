import { createHmac } from 'node:crypto';
import type { Adapter } from '@superfunctions/db';
import type { Hono } from 'hono';
import { vi } from 'vitest';
import type { AccountWorkerEnv } from '../../worker-env.js';

const nodeServer = vi.hoisted(() => ({ serve: vi.fn<(options: { fetch: Hono['fetch'] }) => void>() }));
const runtime = vi.hoisted(() => ({ readDatabase: undefined as unknown as () => unknown }));
const openDatabase = vi.hoisted(() => () => ({ adapter: runtime.readDatabase(), close: async () => {} }));

vi.mock('@hono/node-server', () => nodeServer);
vi.mock('@hono/node-server/conninfo', () => ({ getConnInfo: () => ({ remote: {} }) }));
vi.mock('../../db/node.js', () => ({ createNodeDatabase: openDatabase }));
vi.mock('../../db/cloudflare.js', () => ({ createCloudflareDatabase: openDatabase }));
vi.mock('../../files/processing-container.js', () => ({ FileProcessingContainer: class {} }));

/** Sets the database that the Node and Worker entries open. */
export function useRuntimeDatabase(readDatabase: () => Adapter) {
  runtime.readDatabase = readDatabase;
}

/** Captures the production Node handler without listening on a port. */
export async function loadNodeRuntime() {
  const signals = ['SIGINT', 'SIGTERM'] as const;
  const handlers = signals.map((signal) => process.listeners(signal));
  try {
    await import('../../node.js');
  } finally {
    signals.forEach((signal, index) => {
      for (const listener of process.listeners(signal)) {
        if (!handlers[index].includes(listener)) process.removeListener(signal, listener);
      }
    });
  }
  const [{ fetch }] = nodeServer.serve.mock.calls[0];
  return (request: Request) => fetch(request);
}

/** Loads the production Worker handler, which reads its bindings anew for each request. */
export async function loadWorkerRuntime(readEnv: () => AccountWorkerEnv) {
  const { default: worker } = await import('../../worker.js');
  vi.stubGlobal('ctx', undefined);
  return (request: Request) => worker.fetch(request, readEnv());
}

/** Generates a six-digit RFC 6238 value from the server-issued Base32 enrollment secret. */
export function totp(secret: string, stepOffset = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = Array.from(secret, (char) => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + stepOffset));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
}
