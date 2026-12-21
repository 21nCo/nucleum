import { drizzleAdapter } from "@superfunctions/db/adapters/drizzle";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { AccountDatabase } from "../db/node.js";
import * as schema from "../db/generated/billfn/billfn-schema.js";

/** Opens BillFn's own Drizzle schema over the regional account Postgres. */
export function createAccountBillingDatabase(
  connectionString: string | undefined,
  options: { max: number; prepare?: boolean }
): AccountDatabase {
  if (!connectionString) {
    throw new Error("ACCOUNT_DB Hyperdrive binding or DATABASE_URL is required for BillFn");
  }
  const sql = postgres(connectionString, options);
  return {
    adapter: drizzleAdapter({ db: drizzle(sql, { schema }), dialect: "postgres" }),
    close: () => sql.end({ timeout: 1 })
  };
}
