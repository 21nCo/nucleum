import { readFile } from "node:fs/promises";
import process from "node:process";
import { drizzleAdapter } from "@superfunctions/db/adapters/drizzle";
import { drizzle } from "drizzle-orm/postgres-js";
import { billingDiscountTiers } from "../src/billing/eligibility/discount-tiers.schema.js";
import {
  importDiscountTiers,
  parseLegacyTierExport
} from "../src/billing/eligibility/import-discount-tiers.js";
import { users } from "../src/db/generated/authfn-schema.js";
import { openAuthfnMigrationClient, parseAuthfnDatabaseUrl } from "../src/db/authfn-migration-client.js";

const USAGE = "Usage: tsx scripts/import-discount-tiers.ts <legacy-tier-export.json>";

/**
 * Loads the first-purchase discount tiers of one region's accounts from a
 * legacy export (see `parseLegacyTierExport`) into the regional account
 * database that `DATABASE_URL` names. The export is read and checked before the
 * database is opened, and one transaction writes every change. A repeated run
 * changes nothing. Prints counts only: a file or database error is reduced to
 * its code, because its message can hold account identifiers.
 */
async function main(): Promise<void> {
  const [file, ...rest] = process.argv.slice(2);
  if (!file || file.startsWith("-") || rest.length > 0) throw new Error(USAGE);
  const json = await readFile(file, "utf8").catch((error: unknown) => {
    throw new Error(`the export cannot be read (${errorCode(error)})`);
  });
  const legacyExport = parseLegacyTierExport(json);
  const sql = openAuthfnMigrationClient(parseAuthfnDatabaseUrl(process.env), { max: 1 });
  try {
    const db = drizzle(sql, { schema: { billingDiscountTiers, users } });
    const result = await importDiscountTiers(drizzleAdapter({ db, dialect: "postgres" }), legacyExport);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    throw new Error(`the database refused the import (${errorCode(error)})`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** The file system, PostgreSQL or connection code of an error. Drizzle keeps the code on the error's cause. */
function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  if ("code" in error && typeof error.code === "string") return error.code;
  return error.cause ? errorCode(error.cause) : error.name;
}

await main().catch((error: unknown) => {
  console.error(`Discount tier import failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
