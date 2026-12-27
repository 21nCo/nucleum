import { checkServerIdentity } from 'node:tls';
import { drizzleAdapter } from '@superfunctions/db/adapters/drizzle';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { isVerifiedPostgresTarget, pinnedPostgresRootCa, requireVerifiedPostgresUrl } from './postgres-url.mjs';

export { requireVerifiedPostgresUrl };

/** The name every dev database's certificate carries, whatever host it is reached at. */
const PINNED_CERTIFICATE_NAME = 'localhost';

/**
 * TLS options that accept only a certificate for `localhost` whose chain ends
 * at `rootCa`. Set on the client, so neither the URL nor
 * `NODE_TLS_REJECT_UNAUTHORIZED` can weaken them.
 */
function pinnedTls(rootCa) {
  return Object.freeze({
    ca: rootCa,
    rejectUnauthorized: true,
    checkServerIdentity: (_host, certificate) => checkServerIdentity(PINNED_CERTIFICATE_NAME, certificate)
  });
}

/**
 * Opens the FileFn tables at `FILEFN_DATABASE_URL` with `schema`. The URL is
 * checked before the client is built, and the options postgres.js actually
 * parsed (host list and `ssl`) are checked again before the client is used;
 * postgres.js connects lazily, so nothing connects unless both checks pass.
 * On dev (`FILEFN_DEPLOY_ENVIRONMENT=dev`) a `FILEFN_DATABASE_ROOT_CA_PEM`
 * replaces the URL's TLS mode with `pinnedTls`; elsewhere it throws.
 * `sslrootcert` is a client setting, but postgres.js also copies it from the
 * URL into the startup message, where PostgreSQL refuses it as an unknown
 * parameter. It is removed from the startup parameters only when the client
 * does what it asks or more: with a pinned authority, or for `system`.
 * postgres.js never loads a certificate file, so without a pinned authority a
 * URL that names one keeps the parameter and PostgreSQL refuses the session.
 */
export function openFileFnDatabase(env, schema) {
  const url = env.FILEFN_DATABASE_URL?.trim();
  if (!url) {
    throw new Error('FILEFN_CONTAINER_CONFIG_INVALID: FILEFN_DATABASE_URL is required');
  }
  const rootCa = pinnedPostgresRootCa(env.FILEFN_DATABASE_ROOT_CA_PEM, env.FILEFN_DEPLOY_ENVIRONMENT);
  requireVerifiedPostgresUrl(url, rootCa);
  const tls = rootCa && pinnedTls(rootCa);
  const sql = postgres(url, { max: Number(env.FILEFN_DB_POOL_SIZE ?? 4), ...(tls && { ssl: tls }) });
  const { host: hosts, ssl } = sql.options;
  if (tls ? ssl !== tls : !isVerifiedPostgresTarget({ hosts, ssl })) {
    void sql.end({ timeout: 0 }).catch(() => {});
    throw new Error(
      tls
        ? 'FILEFN_CONTAINER_CONFIG_INVALID: postgres.js would not check the database against its pinned certificate authority'
        : 'FILEFN_CONTAINER_CONFIG_INVALID: postgres.js would connect to a non-loopback FILEFN_DATABASE_URL host without ssl=verify-full'
    );
  }
  const { connection } = sql.options;
  if (tls || connection.sslrootcert === 'system') {
    delete connection.sslrootcert;
  }
  const adapter = drizzleAdapter({ db: drizzle(sql, { schema }), dialect: 'postgres' });
  adapter.close = async () => {
    await sql.end({ timeout: 5 });
  };
  return adapter;
}
