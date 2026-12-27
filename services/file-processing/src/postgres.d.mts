import type { Adapter } from '@superfunctions/db';

export { requireVerifiedPostgresUrl } from './postgres-url.js';

/** Opens the FileFn tables at `FILEFN_DATABASE_URL`; throws unless the connection will verify its server or stay on loopback. */
export declare function openFileFnDatabase(
  env: Record<string, string | undefined>,
  schema: Record<string, unknown>
): Adapter;
