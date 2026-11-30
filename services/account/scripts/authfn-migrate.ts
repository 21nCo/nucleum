import path from "node:path";
import process from "node:process";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import config from "../drizzle.authfn.config";

/**
 * Applies the AuthFn migration history (`drizzle/authfn`, journal
 * `drizzle.__drizzle_migrations_authfn`) on ONE Postgres session that first
 * takes a session-level advisory lock, so runs against one database apply the
 * history one at a time: the lock, the journal read and the migration
 * transaction share that session, and losing the session aborts the run
 * instead of reconnecting without the lock.
 *
 * `lock_timeout` bounds every lock wait on the session, both the advisory lock
 * held by another run and the DDL locks on live AuthFn tables, so a blocked
 * run fails with a nonzero exit instead of queueing auth traffic behind it.
 */
export const AUTHFN_MIGRATION_LOCK_TIMEOUT = "10s";

const serviceDir = path.resolve(import.meta.dirname, "..");
const lockKey = "nucleus_account authfn migrations";
const { out, migrations, dbCredentials } = config as {
  out: string;
  migrations: { schema: string; table: string };
  dbCredentials: { url: string } | Record<string, unknown>;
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
const sql =
  "url" in dbCredentials && typeof dbCredentials.url === "string"
    ? postgres(dbCredentials.url, options)
    : postgres({ ...dbCredentials, ...options });

try {
  await sql.unsafe(`SET lock_timeout = '${AUTHFN_MIGRATION_LOCK_TIMEOUT}'`);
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
  console.error(`authfn:migrate failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  ending = true;
  await sql.end({ timeout: 5 });
}
