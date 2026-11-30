import { defineConfig } from '@superfunctions/cli';
import { getSchema as getFileFnSchema } from '@filefn/server';
import { authfn, authFnPlugins } from 'authfn-v3';
import { authFnApiKeyPlugin } from 'authfn-v3-api-keys';
import { authFnEmailOtpPlugin } from 'authfn-v3-email-otp';
import { authFnMultiRegionPlugin } from 'authfn-v3-multi-region';
import { authFnNativeHandoffPlugin } from 'authfn-v3-native-handoff';
import { authFnPasswordPlugin } from 'authfn-v3-password';
import { authFnSchemaPlugin } from 'authfn-v3-schema-plugin';
import { authFnSocialOAuthPlugin } from 'authfn-v3-social-oauth';
import { authFnTwoFactorPlugin } from 'authfn-v3-two-factor';
import { ACCOUNT_AUTH_NAMESPACE } from './src/auth/constants.ts';
import { nucleusWidgetTokenTables } from './src/plugins/widget-token.schema.ts';

/**
 * The plugin set of `createAccountAuthPlugins`, in its order and with its
 * plugin names, built from the AuthFn 0.10.0 releases that declare AuthFn
 * schema v3. A plugin's tables change only with its `schema` option, which
 * the account never sets, so the runtime policies are left out. The Nucleus
 * plugins contribute only their tables here; the widget-token tables are
 * declared through AuthFn's schema-only plugin. The runtime stays on its own
 * AuthFn pins until TIDY-756 moves them; the `authfn-v3*` aliases are
 * dev-only and exist to generate and verify the v3 schema.
 */
export function accountAuthfnV3Plugins() {
  return authFnPlugins(
    authFnPasswordPlugin(),
    authFnEmailOtpPlugin(),
    authFnSocialOAuthPlugin(),
    authFnTwoFactorPlugin(),
    authFnApiKeyPlugin(),
    authFnMultiRegionPlugin(),
    authFnNativeHandoffPlugin(),
    { name: 'nucleusLifecycle' },
    authFnSchemaPlugin({ name: 'nucleusWidgetTokens', schema: nucleusWidgetTokenTables })
  );
}

/**
 * AuthFn schema source for `superfunctions generate-schema --library authfn`:
 * AuthFn 0.10.0 `getSchema()` for the account plugin set, with the account
 * `nucleus_account` table prefix. AuthFn tables live in the regional account
 * database (`DATABASE_URL`). `authfn()` is side-effect free: it declares the
 * app for codegen and builds no server.
 */
export const authfnSchemaSource = authfn({
  namespace: ACCOUNT_AUTH_NAMESPACE,
  plugins: accountAuthfnV3Plugins()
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
