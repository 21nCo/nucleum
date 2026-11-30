import { defineConfig } from "drizzle-kit";
import { authfnMigrationConnection } from "./src/db/authfn-migration-client.js";

/**
 * AuthFn tables live in the regional account Postgres (`DATABASE_URL`), not
 * the DataFn database. `authfn:migrate` connects with postgres.js, so the URL
 * is checked under the rule postgres.js applies (authfnMigrationConnection):
 * remote connections verify the server certificate, and only dev deploys may
 * pin the root CA (`AUTHFN_DEV_ROOT_CA_PEM`). The history keeps its own
 * journal table: drizzle skips any migration older than the newest journal
 * row, so a shared journal would let one history hide another's.
 */
export const authfnConnection = authfnMigrationConnection(process.env);

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/generated/authfn-schema.ts",
  out: "./drizzle/authfn",
  migrations: { schema: "drizzle", table: "__drizzle_migrations_authfn" },
  dbCredentials:
    authfnConnection.kind === "pinned"
      ? authfnConnection.credentials
      : { url: authfnConnection.url }
});
