import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getTableConfig, type PgColumn } from "drizzle-orm/pg-core";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it } from "vitest";
import { schema } from "../db/sync-schema.js";

const NUMBER = 8;
const migrationsFolder = fileURLToPath(new URL("../../drizzle/datafn", import.meta.url));
const statements = readMigrationFiles({ migrationsFolder })[NUMBER].sql.map((statement) => statement.trim());
const table = getTableConfig(schema.diagnosticReports);

const readTables = (number: number): Record<string, unknown> =>
  JSON.parse(readFileSync(`${migrationsFolder}/meta/${String(number).padStart(4, "0")}_snapshot.json`, "utf8")).tables;

const columnSql = (column: PgColumn) =>
  `"${column.name}" ${column.getSQLType()}${column.primary ? " PRIMARY KEY" : ""}${column.notNull ? " NOT NULL" : ""}`;

describe("diagnostic reports table", () => {
  it("requires every field except the note and the account link", () => {
    expect(table.name).toBe("diagnostic_reports");
    expect(table.columns.map(({ name, notNull }) => [name, notNull])).toEqual([
      ["id", true],
      ["received_at", true],
      ["product", true],
      ["environment", true],
      ["app_version", true],
      ["region_id", true],
      ["report", true],
      ["note", false],
      ["account_id", false]
    ]);
  });

  it("is created by the committed migration with the declared columns and indexes, and nothing else", () => {
    const columns = table.columns.map((column) => `\t${columnSql(column)}`).join(",\n");
    const indexes = table.indexes.map(({ config }) => {
      const on = config.columns.map((column) => `"${(column as PgColumn).name}"`).join(",");
      return `CREATE INDEX "${config.name}" ON "${table.name}" USING btree (${on});`;
    });
    expect(indexes).toEqual([
      'CREATE INDEX "diagnostic_reports_received_at_idx" ON "diagnostic_reports" USING btree ("received_at");',
      'CREATE INDEX "diagnostic_reports_account_id_idx" ON "diagnostic_reports" USING btree ("account_id");'
    ]);
    expect(statements).toEqual([`CREATE TABLE "${table.name}" (\n${columns}\n);`, ...indexes]);
  });

  it("changes no other table in the migration snapshot", () => {
    const { "public.diagnostic_reports": added, ...others } = readTables(NUMBER);
    expect(added).toBeDefined();
    expect(others).toEqual(readTables(NUMBER - 1));
  });
});
