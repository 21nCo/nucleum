import { defineConfig } from "drizzle-kit";

/**
 * BillFn tables live in the regional account Postgres (`DATABASE_URL`) beside
 * AuthFn. This config only names the schema, the history folder and the
 * journal: `billfn:migration:generate` needs no connection, and
 * `billfn:migrate` (scripts/billfn-migrate.ts) connects through the same
 * single parse of `DATABASE_URL`, session checks and advisory lock as
 * `authfn:migrate` (scripts/account-migrate.ts), so no database credentials
 * are exported here. The history keeps its own journal table: drizzle skips
 * any migration older than the newest journal row, so a shared journal would
 * let one history hide another's.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/generated/billfn/billfn-schema.ts",
  out: "./drizzle/billfn",
  migrations: { schema: "drizzle", table: "__drizzle_migrations_billfn" }
});
