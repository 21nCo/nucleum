import { defineConfig } from "drizzle-kit";
import {
  devMigrationRootCa,
  pinnedCaCredentials,
  requireSecureRemotePostgresUrl
} from "./src/db/postgres-security.js";

/**
 * AuthFn tables live in the regional account Postgres (`DATABASE_URL`), not
 * the DataFn database, and follow the DataFn TLS rules: remote connections
 * verify the server certificate, and only dev deploys may pin the root CA
 * (`AUTHFN_DEV_ROOT_CA_PEM`). The history keeps its own journal table:
 * drizzle skips any migration older than the newest journal row, so a shared
 * journal would let one history hide another's.
 */
const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required for AuthFn migrations");
}

const rootCa = devMigrationRootCa({
  DATAFN_DEPLOY_ENVIRONMENT: process.env.AUTHFN_DEPLOY_ENVIRONMENT,
  DATAFN_DEV_ROOT_CA_PEM: process.env.AUTHFN_DEV_ROOT_CA_PEM
});
if (!rootCa) {
  requireSecureRemotePostgresUrl(databaseUrl);
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/generated/authfn-schema.ts",
  out: "./drizzle/authfn",
  migrations: { schema: "drizzle", table: "__drizzle_migrations_authfn" },
  dbCredentials: rootCa
    ? pinnedCaCredentials(databaseUrl, rootCa)
    : { url: databaseUrl }
});
