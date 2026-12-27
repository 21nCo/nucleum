import postgres from 'postgres';
import { describe, expect, it, vi } from 'vitest';
import { createCloudflareDatabase } from './cloudflare.js';
import { createNodeDatabase } from './node.js';
import { requireSecureRemotePostgresUrl } from './postgres-security.js';

/** Loopback to a WHATWG URL parser, but a remote host first to postgres.js. */
const earlyAtAuthority = ['first', 'db.example,second', 'localhost'].join('@');

const entryPoints = [
  ['Node', (url: string) => createNodeDatabase(url)],
  ['Worker without Hyperdrive', (url: string) => createCloudflareDatabase({ DATABASE_URL: url })]
] as const;

describe.each(entryPoints)('account database from the %s entry point', (_name, open) => {
  it.each([
    'postgres://db.example/account',
    'postgres://db.example/account?sslmode=disable',
    'postgres://db.example/account?sslmode=prefer',
    'postgres://db.example/account?sslmode=require',
    'postgres://db.example/account?sslmode=verify-ca',
    'postgres://db.example/account?sslrootcert=SYSTEM',
    'postgres://db.example/account?sslmode=require&sslrootcert=System',
    'postgres://localhost.db.example/account',
    'postgres://localhost,db.example/account',
    `postgres://${earlyAtAuthority}/account`,
    'postgres://localhost#,db.example/account'
  ])('refuses %s', (url) => {
    expect(() => open(url)).toThrow('must use sslmode=verify-full');
  });

  it.each([
    'postgres://db.example/account?sslmode=verify-full',
    'postgresql://db.example:6543/account?sslmode=verify-full',
    'postgres://db.example/account?ssl=verify-full',
    'postgres://db.example/account?sslrootcert=system',
    'postgres://localhost,db.example/account?sslmode=verify-full',
    'postgres://localhost:5432/account',
    'postgres://127.0.0.1:5432/account',
    'postgres://localhost,127.0.0.1:5433/account'
  ])('opens %s', async (url) => {
    const database = open(url);
    expect(database.adapter).toBeDefined();
    await database.close();
  });
});

describe('requireSecureRemotePostgresUrl', () => {
  it.each([
    ['db.example/account?sslrootcert=system', ['db.example'], 'verify-full'],
    ['db.example/account?sslmode=require&sslrootcert=system', ['db.example'], 'verify-full'],
    ['db.example/account?sslmode=verify-full&sslrootcert=SYSTEM', ['db.example'], 'verify-full'],
    ['db.example/account?ssl=verify-full', ['db.example'], 'verify-full'],
    ['db.example/account?sslmode=VERIFY-FULL', ['db.example'], 'VERIFY-FULL'],
    ['localhost,127.0.0.1/account', ['localhost', '127.0.0.1'], false],
    ['LOCALHOST/account', ['LOCALHOST'], false]
  ])('accepts %s, which postgres.js opens on %j with ssl %s', (rest, host, ssl) => {
    const url = `postgres://${rest}`;
    expect(() => requireSecureRemotePostgresUrl(url)).not.toThrow();
    expect(postgres(url).options).toMatchObject({ host, ssl });
  });

  it.each([
    ['db.example/account?sslrootcert=SYSTEM', ['db.example'], false],
    ['db.example/account?sslrootcert=System', ['db.example'], false],
    ['db.example/account?sslmode=require&sslrootcert=SYSTEM', ['db.example'], 'require'],
    ['db.example/account?sslmode=disable&ssl=verify-full', ['db.example'], false],
    [`${earlyAtAuthority}/account`, ['db.example', 'second@localhost'], false],
    ['localhost#,db.example/account', ['localhost#', 'db.example'], false]
  ])('refuses %s, which postgres.js opens on %j with ssl %s', (rest, host, ssl) => {
    const url = `postgres://${rest}`;
    expect(() => requireSecureRemotePostgresUrl(url)).toThrow(
      'must use sslmode=verify-full'
    );
    expect(postgres(url).options).toMatchObject({ host, ssl });
  });
});

describe('account database configuration', () => {
  it('checks the DATABASE_URL the Node entry point reads by default', () => {
    vi.stubEnv('DATABASE_URL', 'postgres://db.example/account');
    try {
      expect(() => createNodeDatabase()).toThrow('must use sslmode=verify-full');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('opens the Hyperdrive connection string as the platform supplies it', async () => {
    const database = createCloudflareDatabase({
      ACCOUNT_DB: { connectionString: 'postgres://binding.hyperdrive.local/account' },
      DATABASE_URL: 'postgres://db.example/account'
    });
    expect(database.adapter).toBeDefined();
    await database.close();
  });
});
