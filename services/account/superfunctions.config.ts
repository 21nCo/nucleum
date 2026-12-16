/**
 * Re-exports `superfunctions.config.mjs`, the one source of the Superfunctions
 * CLI config and the AuthFn and FileFn schema sources, for tools that look for
 * `superfunctions.config.ts`. Plain Node loads the `.mjs` file, so it holds
 * the definitions.
 */
export {
  accountAuthfnV3Plugins,
  authfnSchemaSource,
  filefnSchemaSource,
  default
} from './superfunctions.config.mjs';
