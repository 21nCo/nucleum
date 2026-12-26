import { defineConfig } from '@superfunctions/cli';
import { getSchema as getBillFnSchema } from '@billfn/core';
import { getSchema as getFileFnSchema } from '@filefn/server';
import { authfn, authFnPlugins } from 'authfn';
import { authFnApiKeyPlugin } from '@authfn/api-keys';
import { authFnEmailOtpPlugin } from '@authfn/email-otp';
import { authFnMultiRegionPlugin } from '@authfn/multi-region';
import { authFnNativeHandoffPlugin } from '@authfn/native-handoff';
import { authFnOAuthProviderPlugin } from '@authfn/oauth-provider';
import { authFnPasswordPlugin } from '@authfn/password';
import { authFnSchemaPlugin } from '@authfn/schema-plugin';
import { authFnSocialOAuthPlugin } from '@authfn/social-oauth';
import { authFnTwoFactorPlugin } from '@authfn/two-factor';
import { ACCOUNT_AUTH_NAMESPACE } from './src/auth/constants.ts';
import { nucleusWidgetTokenTables } from './src/plugins/widget-token.schema.ts';

/**
 * The plugin set of `createAccountAuthPlugins`, in its order and with its
 * plugin names, built from the installed AuthFn releases, which declare AuthFn
 * schema v4 (these plugins' tables are the same as in v3). A plugin's tables
 * change only with its `schema` option, which the account never sets, so the
 * runtime policies are left out. The Nucleus plugins contribute only their
 * tables here; the widget-token tables are declared through AuthFn's
 * schema-only plugin. Codegen uses the runtime AuthFn pins so that generation
 * and the service use the same plugin schemas.
 *
 * `includeSchemaOnly` adds the plugins whose tables ship before the service
 * registers them: the OAuth provider, until TIDY-588 switches it on and moves
 * it into the plain list and `createAccountAuthPlugins`.
 *
 * @param {{ includeSchemaOnly?: boolean }} [options]
 */
export function accountAuthfnV3Plugins({ includeSchemaOnly = false } = {}) {
  return authFnPlugins(
    authFnPasswordPlugin(),
    authFnEmailOtpPlugin(),
    authFnSocialOAuthPlugin(),
    authFnTwoFactorPlugin(),
    authFnApiKeyPlugin(),
    { name: 'nucleusPlacements' },
    authFnMultiRegionPlugin(),
    authFnNativeHandoffPlugin(),
    { name: 'nucleusLifecycle' },
    authFnSchemaPlugin({ name: 'nucleusWidgetTokens', schema: nucleusWidgetTokenTables }),
    ...(includeSchemaOnly ? [authFnOAuthProviderPlugin()] : [])
  );
}

/**
 * AuthFn schema source for `superfunctions generate-schema --library authfn`:
 * AuthFn `getSchema()` for the account plugin set, its schema-only plugins
 * included, with the account `nucleus_account` table prefix. AuthFn tables live
 * in the regional account database (`DATABASE_URL`). `authfn()` is side-effect
 * free: it declares the app for codegen and builds no server.
 */
export const authfnSchemaSource = authfn({
  namespace: ACCOUNT_AUTH_NAMESPACE,
  plugins: accountAuthfnV3Plugins({ includeSchemaOnly: true })
});

/**
 * FileFn schema source for `superfunctions generate-schema --library filefn`.
 * FileFn tables live in the regional account Postgres beside DataFn and keep
 * FileFn's default `filefn` table prefix.
 */
export const filefnSchemaSource = {
  [Symbol.for('superfunctions.app')]: {
    libraryName: 'filefn',
    packageName: '@filefn/server'
  },
  config: { namespace: 'filefn' },
  getSchema: () => getFileFnSchema({ namespace: 'filefn' })
};

/**
 * BillFn schema source for `superfunctions generate-schema --library billfn`.
 * BillFn tables live in the regional account Postgres (`DATABASE_URL`) beside
 * AuthFn, with the `billfn` table prefix that `createBillFn({ namespace:
 * 'billfn' })` reads and writes.
 */
export const billfnSchemaSource = {
  [Symbol.for('superfunctions.app')]: {
    libraryName: 'billfn',
    packageName: '@billfn/core'
  },
  config: { namespace: 'billfn' },
  getSchema: () => getBillFnSchema({ namespace: 'billfn' })
};

export default defineConfig({
  adapter: {
    type: 'drizzle',
    drizzle: {
      dialect: 'postgres',
      connectionString: process.env.DATABASE_URL
        ?? 'postgres://postgres:postgres@127.0.0.1:5432/nucleus_account'
    }
  },
  libraries: ['./superfunctions.config.mjs'],
  migrationsDir: './drizzle'
});
