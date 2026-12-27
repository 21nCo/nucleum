import { spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSecureContext, TLSSocket } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFileFnDatabase } from '../../../file-processing/src/postgres.mjs';
import * as filefnSchema from '../db/generated/filefn/filefn-schema.js';
import { findDocker, run, startDisposablePostgres, waitUntil, type DisposablePostgres } from '../testing/disposable-postgres.js';
import { resolveFileProcessingContainerEnv } from './processing.js';

interface Certificate {
  name: string;
  cert: string;
  key: string;
}

const directory = mkdtempSync(path.join(tmpdir(), 'nucleum-database-ca-test-'));
const authorities: Record<string, string> = {};
const certificates: Record<string, Certificate> = {};
const NEW_KEY = ['-newkey', 'rsa:2048', '-nodes', '-sha256'];

function openssl(...args: string[]) {
  run('openssl', args, { cwd: directory });
}

function createAuthority(name: string) {
  openssl('req', '-x509', ...NEW_KEY, '-days', '1', '-subj', '/CN=root-ca', '-keyout', `${name}.key`, '-out', `${name}.crt`);
  authorities[name] = readFileSync(path.join(directory, `${name}.crt`), 'utf8');
}

function createCertificate(name: string, authority: string, host: string) {
  writeFileSync(path.join(directory, `${name}.ext`), `subjectAltName=DNS:${host}\n`);
  openssl('req', '-new', ...NEW_KEY, '-subj', `/CN=${host}`, '-keyout', `${name}.key`, '-out', `${name}.csr`);
  openssl(
    'x509', '-req', '-sha256', '-days', '1', '-in', `${name}.csr`, '-CA', `${authority}.crt`, '-CAkey', `${authority}.key`,
    '-CAcreateserial', '-extfile', `${name}.ext`, '-out', `${name}.crt`
  );
  const read = (extension: string) => readFileSync(path.join(directory, `${name}.${extension}`), 'utf8');
  certificates[name] = { name, cert: read('crt'), key: read('key') };
}

beforeAll(() => {
  createAuthority('pinned');
  createAuthority('other');
  createCertificate('localhost', 'pinned', 'localhost');
  createCertificate('renamed', 'pinned', 'db.example');
});

afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** Reads the files table through the container's own client, with `authority` pinned when it is given. */
async function readFiles(url: string, authority?: string) {
  const pinned = authority && { FILEFN_DATABASE_ROOT_CA_PEM: authorities[authority], FILEFN_DEPLOY_ENVIRONMENT: 'dev' };
  const database = openFileFnDatabase({ FILEFN_DATABASE_URL: url, ...(pinned || {}) }, filefnSchema);
  try {
    return await database.findMany({ model: 'files', where: [] });
  } finally {
    await database.close();
  }
}

/** The messages and codes of an error and its causes. */
function reasons(error: unknown): string {
  const { message, code, cause } = error as Error & { code?: string };
  return [code, message, cause ? reasons(cause) : ''].join(' ');
}

const REFUSED: Array<[string, string | null, string, RegExp]> = [
  [
    'a certificate of another authority', 'localhost', 'other',
    /SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|CERT_SIGNATURE_FAILURE/
  ],
  ['a certificate for another name', 'renamed', 'pinned', /ERR_TLS_CERT_ALTNAME_INVALID/],
  ['a connection without TLS', null, 'pinned', /ERR_SSL|ECONNRESET|CONNECTION_CLOSED/]
];

function int32(value: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32BE(value);
  return bytes;
}

/** A Postgres startup-phase message: its length header, then `fields`. */
function startupMessage(...fields: Array<number | string>) {
  const body = Buffer.concat(fields.map((field) => (typeof field === 'string' ? Buffer.from(field) : int32(field))));
  return Buffer.concat([int32(body.length + 4), body]);
}

const SSL_REQUEST = startupMessage(80877103);
const PROTOCOL_VERSION = 196608;
const STARTUP = startupMessage(PROTOCOL_VERSION, 'application_name\0split\0\0');
const MAX_STARTUP_LENGTH = 10_000;
const REACHED = 'handshake server reached';

/**
 * Calls `receive` once with the first Postgres startup-phase message, after as
 * many bytes as its length header declares have arrived in any number of chunks.
 * A length above PostgreSQL's own limit, such as the start of a TLS hello, is no
 * startup message; what has arrived is passed on at once.
 */
function onceMessage(socket: EventEmitter, receive: (message: Buffer) => void) {
  let received = Buffer.alloc(0);
  const collect = (chunk: Buffer) => {
    received = Buffer.concat([received, chunk]);
    if (received.length < 4) return;
    const length = received.readUInt32BE(0);
    if (length <= MAX_STARTUP_LENGTH && received.length < length) return;
    socket.off('data', collect);
    receive(received);
  };
  socket.on('data', collect);
}

/**
 * A server that speaks only the start of the Postgres protocol: it answers the
 * TLS request (`S` with a certificate, `N` without) and then ends any session
 * whose startup message arrives with the error `REACHED`. A startup message that
 * comes without a TLS request is recorded as a plaintext session. `startups`
 * holds the parameter names and values of each startup message.
 */
async function startHandshakeServer(certificate: Certificate | null) {
  const sessions: Array<'tls' | 'plaintext'> = [];
  const startups: string[][] = [];
  const isStartup = (message: Buffer) => message.length >= 8 && message.readInt32BE(4) === PROTOCOL_VERSION;
  const answer = (socket: Socket, kind: 'tls' | 'plaintext', message: Buffer) => {
    if (!isStartup(message)) {
      socket.destroy();
      return;
    }
    sessions.push(kind);
    startups.push(message.toString('utf8', 8).split('\0'));
    const fields = Buffer.from(`SFATAL\0C28000\0M${REACHED}\0\0`);
    const header = Buffer.from([0x45, 0, 0, 0, 0]);
    header.writeInt32BE(fields.length + 4, 1);
    socket.end(Buffer.concat([header, fields]));
  };
  const server: Server = createServer((socket) => {
    socket.on('error', () => undefined);
    onceMessage(socket, (first) => {
      if (isStartup(first)) {
        answer(socket, 'plaintext', first);
        return;
      }
      if (!certificate) {
        onceMessage(socket, (message) => answer(socket, 'plaintext', message));
        socket.write('N');
        return;
      }
      const secure = new TLSSocket(socket, { isServer: true, secureContext: createSecureContext(certificate) });
      secure.on('error', () => undefined);
      onceMessage(secure, (message) => answer(secure, 'tls', message));
      socket.write('S');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `postgres://127.0.0.1:${port}/files?sslmode=disable`,
    sessions,
    startups,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

describe('pinned database authority: TLS handshake', () => {
  it.each([['TLS request', SSL_REQUEST], ['startup message', STARTUP]])('reads a %s that arrives one byte at a time', (_label, message) => {
    const socket = new EventEmitter();
    const receive = vi.fn();
    onceMessage(socket, receive);
    for (const byte of message.subarray(0, -1)) socket.emit('data', Buffer.from([byte]));
    expect(receive).not.toHaveBeenCalled();
    socket.emit('data', message.subarray(-1));
    expect(receive.mock.calls).toEqual([[message]]);
    expect(socket.listenerCount('data')).toBe(0);
  });

  it('answers a TLS request without a certificate and then reads the startup message', async () => {
    const server = await startHandshakeServer(null);
    const client = connect(Number(new URL(server.url).port), '127.0.0.1');
    const replies: Buffer[] = [];
    client.on('data', (reply) => replies.push(reply));
    const closed = once(client, 'close');
    const answered = once(client, 'data');
    client.write(SSL_REQUEST);
    expect(String((await answered)[0])).toBe('N');
    client.write(STARTUP);
    await closed;
    await server.close();
    expect(Buffer.concat(replies).toString()).toContain(REACHED);
    expect(server.startups).toEqual([['application_name', 'split', '', '']]);
  });

  it.each([['without', null], ['with', 'localhost']])(
    'records a plaintext startup message without a TLS request on a server %s a certificate',
    async (_label, certificate) => {
      const server = await startHandshakeServer(certificate ? certificates[certificate] : null);
      const client = connect(Number(new URL(server.url).port), '127.0.0.1');
      const replies: Buffer[] = [];
      client.on('data', (reply) => replies.push(reply));
      const closed = once(client, 'close');
      client.write(STARTUP);
      await closed;
      await server.close();
      expect(Buffer.concat(replies).toString()).toContain(REACHED);
      expect(server.sessions).toEqual(['plaintext']);
    }
  );

  it('sends its startup message over TLS to a localhost certificate of the pinned authority', async () => {
    const server = await startHandshakeServer(certificates.localhost);
    const error = await readFiles(server.url, 'pinned').catch(reasons);
    await server.close();
    expect(error).toContain(REACHED);
    expect(server.sessions).toEqual(['tls']);
  });

  it.each(['sslrootcert=system', 'sslrootcert=/etc/ca.pem&sslmode=verify-full'])(
    'keeps %s out of the startup message, where PostgreSQL refuses it',
    async (query) => {
      const server = await startHandshakeServer(certificates.localhost);
      const error = await readFiles(server.url.replace('sslmode=disable', query), 'pinned').catch(reasons);
      await server.close();
      expect(error).toContain(REACHED);
      expect(server.startups).toHaveLength(1);
      expect(server.startups[0]).toContain('application_name');
      expect(server.startups[0]).not.toContain('sslrootcert');
    }
  );

  describe('without a pinned authority', () => {
    beforeEach(() => vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0'));
    afterEach(() => vi.unstubAllEnvs());

    it.each(['sslrootcert=system', 'sslmode=verify-full&sslrootcert=/etc/ca.pem'])('keeps %s in the startup message', async (query) => {
      const server = await startHandshakeServer(certificates.localhost);
      const error = await readFiles(server.url.replace('sslmode=disable', query)).catch(reasons);
      await server.close();
      expect(error).toContain(REACHED);
      expect(server.sessions).toEqual(['tls']);
      expect(server.startups[0]).toContain('sslrootcert');
    });
  });

  it.each(REFUSED)('refuses %s', async (_label, certificate, authority, reason) => {
    const server = await startHandshakeServer(certificate ? certificates[certificate] : null);
    const error = await readFiles(server.url, authority).catch(reasons);
    await server.close();
    expect(error).toMatch(reason);
    expect(server.sessions).toEqual([]);
  });
});

const docker = findDocker();
const dockerRuns = docker !== undefined && spawnSync(docker, ['info'], { stdio: 'ignore', timeout: 20_000 }).status === 0;

describe.skipIf(!dockerRuns)('pinned database authority: PostgreSQL in Docker', () => {
  let postgres: DisposablePostgres;

  /** Restarts TLS with `certificate`, or turns it off, and waits until new sessions see it. */
  async function serve(certificate: Certificate | null) {
    const setting = certificate ? 'ssl_cert_file' : 'ssl';
    const value = certificate ? `/tmp/${certificate.name}.crt` : 'off';
    if (certificate) {
      for (const [extension, input] of [['crt', certificate.cert], ['key', certificate.key]]) {
        const file = `/tmp/${certificate.name}.${extension}`;
        run(postgres.docker, ['exec', '-i', '-u', 'postgres', postgres.container, 'sh', '-c', `umask 077; cat > ${file}`], { input });
      }
      postgres.sql('postgres', `ALTER SYSTEM SET ssl_cert_file = '${value}'`);
      postgres.sql('postgres', `ALTER SYSTEM SET ssl_key_file = '/tmp/${certificate.name}.key'`);
    }
    postgres.sql('postgres', `ALTER SYSTEM SET ssl = ${certificate ? 'on' : 'off'}`);
    postgres.sql('postgres', 'SELECT pg_reload_conf()');
    expect(await waitUntil(() => postgres.sql('postgres', `SHOW ${setting}`) === value, 40)).toBe(true);
  }

  beforeAll(async () => {
    postgres = await startDisposablePostgres();
    const migrations = fileURLToPath(new URL('../../drizzle/filefn/', import.meta.url));
    for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
      postgres.sql('postgres', readFileSync(path.join(migrations, file), 'utf8'));
    }
  }, 120_000);

  afterAll(() => postgres?.stop());

  it('reads the files table with the authority of the database pinned', async () => {
    await serve(certificates.localhost);
    expect(await readFiles(postgres.url('postgres'), 'pinned')).toEqual([]);
  }, 30_000);

  it.each(['sslrootcert=system', 'sslmode=verify-full', 'ssl=verify-full'])(
    'reads the files table when the URL also says %s',
    async (query) => {
      await serve(certificates.localhost);
      expect(await readFiles(`${postgres.url('postgres')}?${query}`, 'pinned')).toEqual([]);
    },
    30_000
  );

  it.each(['system', '/etc/ca.pem'])(
    'refuses sslrootcert=%s without a pinned authority, also when Node checks no certificates',
    async (value) => {
      await serve(certificates.localhost);
      vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
      const result = await readFiles(`${postgres.url('postgres')}?sslrootcert=${value}`)
        .catch(reasons)
        .finally(() => vi.unstubAllEnvs());
      expect(result).toMatch(/unrecognized configuration parameter "sslrootcert"/);
    },
    30_000
  );

  it.each(REFUSED)('refuses %s', async (_label, certificate, authority, reason) => {
    await serve(certificate ? certificates[certificate] : null);
    expect(await readFiles(postgres.url('postgres'), authority).catch(reasons)).toMatch(reason);
  }, 30_000);
});

describe('pinned database authority: where it applies', () => {
  const PEM = 'not a real certificate';
  const URL_WITHOUT_TLS = 'postgres://db.example/files';
  const storage = ['ACCOUNT_ID', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'].map((name) => [`FILEFN_R2_${name}`, 'test']);
  const workerEnv = { ...Object.fromEntries(storage), FILEFN_PROCESSING_DATABASE_URL: URL_WITHOUT_TLS };
  const resolve = (env: Record<string, string>) => resolveFileProcessingContainerEnv({ ...workerEnv, ...env }, 'useast');

  afterEach(() => vi.unstubAllEnvs());

  it('is passed to the container on dev', async () => {
    expect(
      await resolve({ FILEFN_PROCESSING_DATABASE_ROOT_CA_PEM: PEM, FILEFN_PROCESSING_DEPLOY_ENVIRONMENT: 'dev' })
    ).toMatchObject({ FILEFN_DATABASE_ROOT_CA_PEM: PEM, FILEFN_DEPLOY_ENVIRONMENT: 'dev' });
  });

  it.each(['pre', 'live', ''])('stops the Worker and the container when the environment is "%s"', async (environment) => {
    const reason = /pinned database certificate authority is allowed only in the dev environment/;
    await expect(
      resolve({ FILEFN_PROCESSING_DATABASE_ROOT_CA_PEM: PEM, FILEFN_PROCESSING_DEPLOY_ENVIRONMENT: environment })
    ).rejects.toThrow(reason);
    expect(() =>
      openFileFnDatabase(
        { FILEFN_DATABASE_URL: URL_WITHOUT_TLS, FILEFN_DATABASE_ROOT_CA_PEM: PEM, FILEFN_DEPLOY_ENVIRONMENT: environment },
        filefnSchema
      )
    ).toThrow(reason);
  });

  it('keeps the certificate rule on dev without one', async () => {
    const reason = /must use sslmode=verify-full/;
    await expect(resolve({ FILEFN_PROCESSING_DEPLOY_ENVIRONMENT: 'dev' })).rejects.toThrow(reason);
    expect(() =>
      openFileFnDatabase({ FILEFN_DATABASE_URL: URL_WITHOUT_TLS, FILEFN_DEPLOY_ENVIRONMENT: 'dev' }, filefnSchema)
    ).toThrow(reason);
  });

  it('is rendered for dev regions with a container only, each with its own', async () => {
    const service = new URL('../../', import.meta.url);
    const { renderConfig } = await import(new URL('scripts/wrangler-config.mjs', service).href);
    const config = JSON.parse(readFileSync(new URL('config/environments.json', service), 'utf8'));
    const render = (environment: string, mode: string): string => {
      const changed = structuredClone(config);
      changed.environments[environment].fileProcessingMode = mode;
      return renderConfig(changed, environment);
    };
    const cases = ['dev', 'pre', 'live', 'local'].flatMap((environment) =>
      ['local', 'remote', 'both'].map((mode) => [environment, mode] as const)
    );
    const regions = ['insouth', 'useast', 'euwest'];
    for (const region of regions) vi.stubEnv(`AUTHFN_${region.toUpperCase()}_ROOT_CA_PEM`, '');
    const before = cases.map((args) => render(...args));
    for (const region of regions) vi.stubEnv(`AUTHFN_${region.toUpperCase()}_ROOT_CA_PEM`, `${region}\nauthority\n`);

    cases.forEach(([environment, mode], index) => {
      const rendered = render(environment, mode);
      if (environment !== 'dev' || mode === 'local') {
        expect(rendered, `${environment} ${mode}`).toBe(before[index]);
        return;
      }
      for (const region of regions) {
        const vars = rendered.split(`[env.dev-${region}.vars]`)[1].split('\n\n')[0];
        expect(vars).toContain(`FILEFN_PROCESSING_DATABASE_ROOT_CA_PEM = "${region}\\nauthority"`);
        expect(vars).toContain('FILEFN_PROCESSING_DEPLOY_ENVIRONMENT = "dev"');
      }
    });
  });
});
