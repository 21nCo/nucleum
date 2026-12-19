import { getTableConfig, type PgColumn } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { schema } from "./generated/datafn/datafn-schema.drizzle.js";
import { __datafn_changes } from "./sync-schema.js";

const generated = getTableConfig(schema.__datafn_changes);
const deployed = getTableConfig(__datafn_changes);
const columnShape = (column: PgColumn) => ({
  type: column.getSQLType(), notNull: column.notNull, primary: column.primary
});

describe("DataFn change-log mapping", () => {
  it.each(generated.columns)("preserves generated column $name", (column) => {
    const actual = deployed.columns.find(({ name }) => name === column.name);
    expect(actual && columnShape(actual)).toEqual(columnShape(column));
  });

  it.each(generated.indexes)("preserves generated index $config.name", ({ config }) => {
    const { table, ...expected } = config;
    const actual = deployed.indexes.find((index) => index.config.name === expected.name);
    expect(actual).toBeDefined();
    const { table: deployedTable, ...definition } = actual!.config;
    expect(getTableConfig(deployedTable).name).toBe(getTableConfig(table).name);
    expect(definition).toEqual(expected);
  });
});
