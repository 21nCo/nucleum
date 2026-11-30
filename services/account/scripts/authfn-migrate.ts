import path from "node:path";
import process from "node:process";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { openAuthfnMigrationClient } from "../src/db/authfn-migration-client.js";
import config, { authfnConnection } from "../drizzle.authfn.config";

/**
 * Applies the AuthFn migration history (`drizzle/authfn`, journal
 * `drizzle.__drizzle_migrations_authfn`) on ONE Postgres session that first
 * takes a session-level advisory lock, so runs against one database apply the
 * history one at a time: the lock, the journal read and the migration
 * transaction share that session, and losing the session aborts the run
 * instead of reconnecting without the lock.
 *
 * The session's `search_path` is `public` alone: the history creates and
 * alters tables by unqualified name, while its guards and foreign keys name
 * `public`, so a schema named after the migrating role (first in the default
 * `"$user", public`) must not receive the tables instead.
 *
 * `lock_timeout` bounds every lock wait on the session (the advisory lock
 * held by another run and the DDL locks on live AuthFn tables), and
 * `statement_timeout` bounds every statement, so a slow index build fails,
 * rolls back and exits nonzero instead of holding its table locks. The table
 * locks the history takes are held until its transaction commits.
 */
export const AUTHFN_MIGRATION_LOCK_TIMEOUT = "10s";
/** The longest one migration statement may run; see `AUTHFN_MIGRATION_LOCK_TIMEOUT`. */
export const AUTHFN_MIGRATION_STATEMENT_TIMEOUT = "30s";

const serviceDir = path.resolve(import.meta.dirname, "..");
const lockKey = "nucleus_account authfn migrations";
const { out, migrations } = config as {
  out: string;
  migrations: { schema: string; table: string };
};

let sessionLost = false;
let ending = false;
const options = {
  max: 1,
  idle_timeout: 0,
  max_lifetime: 0,
  onnotice: () => undefined,
  /** A closed session has released the lock; refuse every later query rather than reconnect. */
  onclose: () => {
    if (ending) return;
    sessionLost = true;
    void sql.end({ timeout: 0 });
  }
};
const sql = openAuthfnMigrationClient(authfnConnection, options);

try {
  await sql.unsafe("SET search_path = public");
  await sql.unsafe(`SET lock_timeout = '${AUTHFN_MIGRATION_LOCK_TIMEOUT}'`);
  await sql.unsafe(`SET statement_timeout = '${AUTHFN_MIGRATION_STATEMENT_TIMEOUT}'`);
  await sql`SELECT pg_advisory_lock(hashtext(${lockKey}))`;
  await migrate(drizzle(sql), {
    migrationsFolder: path.resolve(serviceDir, out),
    migrationsSchema: migrations.schema,
    migrationsTable: migrations.table
  });
  if (sessionLost) throw new Error("The AuthFn migration session closed before the run finished");
  const [{ count }] = await sql<{ count: string }[]>`SELECT count(*) FROM ${sql(migrations.schema)}.${sql(migrations.table)}`;
  console.log(`authfn:migrate: the journal lists ${count} AuthFn migrations`);
} catch (error) {
  console.error(`authfn:migrate failed: ${describe(error)}`);
  process.exitCode = 1;
} finally {
  ending = true;
  await sql.end({ timeout: 5 });
}

/** The error's message followed by its causes' (drizzle wraps the Postgres error, such as a statement timeout, in `cause`). */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause === undefined ? error.message : `${error.message}\ncaused by: ${describe(error.cause)}`;
}
