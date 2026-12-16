import { defineConfig } from "drizzle-kit";

/**
 * AuthFn tables live in the regional account Postgres (`DATABASE_URL`), not
 * the DataFn database. This config only names the schema, the history folder
 * and the journal: `authfn:migration:generate` needs no connection, and
 * `authfn:migrate` connects itself from its single parse of `DATABASE_URL`
 * (src/db/authfn-migration-client.ts), so no database credentials are
 * exported here. The history keeps its own journal table: drizzle skips any
 * migration older than the newest journal row, so a shared journal would let
 * one history hide another's.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/generated/authfn-schema.ts",
  out: "./drizzle/authfn",
  migrations: { schema: "drizzle", table: "__drizzle_migrations_authfn" }
});
