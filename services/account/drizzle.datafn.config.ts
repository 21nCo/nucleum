import { defineConfig } from "drizzle-kit";
import {
  devMigrationRootCa,
  pinnedCaCredentials,
  requireSecureRemotePostgresUrl
} from "./src/db/postgres-security.js";

const databaseUrl = process.env.DATAFN_DATABASE_URL?.trim();
if (!databaseUrl) {
  throw new Error("DATAFN_DATABASE_URL is required for DataFn migrations");
}

const rootCa = devMigrationRootCa(process.env);
if (!rootCa) {
  requireSecureRemotePostgresUrl(databaseUrl);
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/sync-schema.ts",
  out: "./drizzle/datafn",
  dbCredentials: rootCa
    ? pinnedCaCredentials(databaseUrl, rootCa)
    : { url: databaseUrl }
});
