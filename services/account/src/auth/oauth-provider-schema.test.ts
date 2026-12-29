import { readFileSync } from 'node:fs';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import {
  authFnOAuthProviderPlugin,
  OAUTH_AUTHORIZE_PATH,
  OAUTH_DEVICE_AUTHORIZATION_PATH,
  OAUTH_DEVICE_VERIFICATION_PATH,
  OAUTH_INTROSPECTION_PATH,
  OAUTH_METADATA_PATH,
  OAUTH_REGISTRATION_PATH,
  OAUTH_REVOCATION_PATH,
  OAUTH_TOKEN_PATH
} from '@authfn/oauth-provider';
import { afterEach, describe, expect, it } from 'vitest';
import * as authfnTables from '../db/generated/authfn-schema.js';
import { createAccountTestHarness, type AccountTestHarness } from '../testing/harness.js';
import { createAccountAuthPlugins } from './plugins.js';

const TABLE_PREFIX = 'nucleus_account_oauth_provider_';
const provider = authFnOAuthProviderPlugin();
const providerTables = Object.values(authfnTables)
  .map((table) => getTableConfig(table as PgTable))
  .filter((table) => table.name.startsWith(TABLE_PREFIX));

/** The provider routes held until the browser flow is available. */
const providerRoutes = [
  ['GET', OAUTH_METADATA_PATH],
  ['POST', OAUTH_REGISTRATION_PATH],
  ['POST', OAUTH_DEVICE_AUTHORIZATION_PATH],
  ['GET', OAUTH_DEVICE_VERIFICATION_PATH],
  ['POST', OAUTH_DEVICE_VERIFICATION_PATH]
];

let harness: AccountTestHarness | undefined;

afterEach(async () => {
  await harness?.reset();
  harness = undefined;
});

/** The harness's answer to a request, without its per-request ID. */
async function answer(method: string, path: string) {
  const origin = 'http://127.0.0.1:8787';
  const response = await harness!.app.fetch(new Request(`${origin}${path}`, {
    method,
    headers: { origin, 'content-type': 'application/json' },
    body: method === 'POST' ? '{}' : undefined
  }));
  return { status: response.status, body: (await response.text()).replace(/"requestId":"[^"]*"/, '"requestId":""') };
}

/** The tables the installed provider declares, by physical name, with their column names. */
function declaredTables(): Record<string, string[]> {
  const schema = typeof provider.schema === 'function' ? provider.schema({} as never) : provider.schema;
  return Object.fromEntries((schema ?? []).map((table) => [
    `nucleus_account_${table.modelName}`,
    Object.entries(table.fields).map(([key, field]) => field.fieldName ?? key).sort()
  ]));
}

describe('OAuth provider tables', () => {
  it('maps every table and column the installed provider declares, with the account prefix', () => {
    const generated = Object.fromEntries(
      providerTables.map((table) => [table.name, table.columns.map((column) => column.name).sort()])
    );
    expect(Object.keys(generated)).toHaveLength(10);
    expect(generated).toEqual(declaredTables());
  });

  it('creates exactly those tables in one migration that touches no other table', () => {
    const migration = readFileSync(
      new URL('../../drizzle/authfn/0002_oauth_provider.sql', import.meta.url),
      'utf8'
    );
    const created = [...migration.matchAll(/CREATE TABLE IF NOT EXISTS "([^"]+)"/g)].map((match) => match[1]);
    expect(created.sort()).toEqual(providerTables.map((table) => table.name).sort());
    const statements = migration
      .replace(/^(?:--[^\n]*\n)*/, '')
      .split('--> statement-breakpoint')
      .map((part) => part.trim());
    const indexes = providerTables.flatMap((table) => table.indexes);
    expect(statements).toHaveLength(providerTables.length + indexes.length);
    for (const statement of statements) {
      expect(statement.match(/;/g)).toHaveLength(1);
      expect(statement).toMatch(
        /^CREATE (?:TABLE IF NOT EXISTS|(?:UNIQUE )?INDEX IF NOT EXISTS "[^"]+" ON) "nucleus_account_oauth_provider_/
      );
    }
  });
});

describe('OAuth provider routes', () => {
  it('registers the provider once in the running plugin set', () => {
    expect(createAccountAuthPlugins().filter((plugin) => plugin.name === provider.name)).toHaveLength(1);
  });

  it('registers the provider routes except discovery, registration and device sign-in', () => {
    harness = createAccountTestHarness({ enableRateLimit: false });
    const { router } = harness.services.auth;
    expect(router.match('POST', '/auth/sign-in/password')).not.toBeNull();
    for (const [method, path] of [
      ['GET', OAUTH_AUTHORIZE_PATH],
      ['POST', OAUTH_AUTHORIZE_PATH],
      ['POST', OAUTH_TOKEN_PATH],
      ['POST', OAUTH_REVOCATION_PATH],
      ['POST', OAUTH_INTROSPECTION_PATH]
    ]) {
      expect(router.match(method, `/auth${path}`), `${method} ${path}`).not.toBeNull();
    }
    for (const [method, path] of providerRoutes) {
      expect(router.match(method, `/auth${path}`), `${method} ${path}`).toBeNull();
    }
  });

  it.each(providerRoutes)('answers %s %s like a path that does not exist', async (method, path) => {
    harness = createAccountTestHarness({ enableRateLimit: false });
    for (const prefix of ['', '/auth']) {
      expect(await answer(method, `${prefix}${path}`)).toEqual(await answer(method, `${prefix}/no-such-route`));
    }
  });
});
