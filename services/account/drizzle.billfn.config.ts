import { defineConfig } from "drizzle-kit";
import {
  authfnMigrationClientOptions,
  parseAuthfnDatabaseUrl
} from "./src/db/authfn-migration-client.js";

/**
 * BillFn tables live in the regional account Postgres (`DATABASE_URL`) beside
 * AuthFn, so BillFn migrations read that URL with the same single parse and
 * TLS rules as `authfn:migrate` (verify-full to a DNS name, no TLS only on
 * loopback, the pinned dev CA under `AUTHFN_DEPLOY_ENVIRONMENT=dev`). The
 * history keeps its own journal table: drizzle skips any migration older than
 * the newest journal row, so a shared journal would let one history hide
 * another's.
 */
const target = parseAuthfnDatabaseUrl(process.env);

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/generated/billfn/billfn-schema.ts",
  out: "./drizzle/billfn",
  dbCredentials: {
    host: target.host,
    port: target.port,
    user: target.user,
    password: target.password,
    database: target.database,
    ssl: authfnMigrationClientOptions(target).ssl
  },
  migrations: { schema: "drizzle", table: "__drizzle_migrations_billfn" }
});
