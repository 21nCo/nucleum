import path from "node:path";
import process from "node:process";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import {
  openAuthfnMigrationClient,
  parseAuthfnDatabaseUrl,
  prepareAuthfnMigrationSession
} from "../src/db/authfn-migration-client.js";

/**
 * Applies one migration history of the regional account database, named by
 * its drizzle config (`drizzle.authfn.config.ts` for AuthFn,
 * `drizzle.billfn.config.ts` for BillFn, each with its own journal table) on
 * ONE Postgres session built from
 * the single parse of `DATABASE_URL` (parseAuthfnDatabaseUrl). The session
 * bounds each lock wait and statement, proves it reached the parsed database
 * as the parsed user (and over TLS when remote), refuses AuthFn tables in any
 * schema but `public`, pins `search_path`, and only then takes the
 * advisory lock that serializes runs, checking the schemas again once it
 * holds it (prepareAuthfnMigrationSession). The lock, the journal read and the
 * migration transaction share that session, and losing the session aborts
 * the run instead of reconnecting without the lock. The table locks the
 * history takes are held until its transaction commits.
 */
export async function migrateAccountHistory(
  library: string,
  config: { out?: string; migrations?: { schema?: string; table?: string } }
): Promise<void> {
  const serviceDir = path.resolve(import.meta.dirname, "..");
  const { out, migrations } = config as {
    out: string;
    migrations: { schema: string; table: string };
  };
  const label = `${library.toLowerCase()}:migrate`;

  let sql: ReturnType<typeof openAuthfnMigrationClient> | undefined;
  let sessionLost = false;
  let ending = false;

  try {
    const target = parseAuthfnDatabaseUrl(process.env);
    const client = openAuthfnMigrationClient(target, {
      max: 1,
      idle_timeout: 0,
      max_lifetime: 0,
      onnotice: () => undefined,
      /** A closed session has released the lock; refuse every later query rather than reconnect. */
      onclose: () => {
        if (ending) return;
        sessionLost = true;
        void client.end({ timeout: 0 });
      }
    });
    sql = client;
    await prepareAuthfnMigrationSession(client, target);
    await migrate(drizzle(client), {
      migrationsFolder: path.resolve(serviceDir, out),
      migrationsSchema: migrations.schema,
      migrationsTable: migrations.table
    });
    if (sessionLost) throw new Error(`The ${library} migration session closed before the run finished`);
    const [{ count }] = await client<{ count: string }[]>`SELECT count(*) FROM ${client(migrations.schema)}.${client(migrations.table)}`;
    console.log(`${label}: the journal lists ${count} ${library} migrations`);
  } catch (error) {
    console.error(`${label} failed: ${describe(error)}`);
    process.exitCode = 1;
  } finally {
    ending = true;
    await sql?.end({ timeout: 5 });
  }
}

/**
 * The error's message followed by its causes' (drizzle wraps the Postgres
 * error, such as a statement timeout, in `cause`). A thrown string is shown
 * as is; any other non-Error value only by its type.
 */
function describe(error: unknown): string {
  if (typeof error === "string") return error;
  if (!(error instanceof Error)) return `a thrown ${typeof error} value`;
  return error.cause === undefined ? error.message : `${error.message}\ncaused by: ${describe(error.cause)}`;
}
