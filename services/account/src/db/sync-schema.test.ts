import { is, type SQL } from "drizzle-orm";
import { getTableConfig, PgDialect, PgTable, type PgColumn } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { schema as generatedSchema } from "./generated/datafn/datafn-schema.drizzle.js";
import * as syncSchema from "./sync-schema.js";

const generated = getTableConfig(generatedSchema.__datafn_changes);
const deployed = getTableConfig(syncSchema.schema.__datafn_changes);
const columnShape = (column: PgColumn) => ({
  type: column.getSQLType(), notNull: column.notNull, primary: column.primary
});

describe("DataFn change-log mapping", () => {
  it("shares the account mapping with the Drizzle Kit table exports", () => {
    const exportedTables = Object.entries(syncSchema).filter(([, value]) => is(value, PgTable));
    expect(Object.keys(syncSchema.schema).sort()).toEqual(exportedTables.map(([name]) => name).sort());
    for (const [name, table] of exportedTables) {
      expect(syncSchema.schema[name as keyof typeof syncSchema.schema]).toBe(table);
    }
  });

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

describe("Link table mapping", () => {
  it("adds the tag index and its filter field to the generated table itself", () => {
    const links = getTableConfig(syncSchema.schema.record_links);
    expect(syncSchema.schema.record_links).toBe(generatedSchema.record_links);
    expect(links.primaryKeys).toHaveLength(1);
    expect(links.indexes.map(({ config }) => config.name)).toEqual([
      "idx_record_links___ns", "record_links_in_out_idx", "record_links_in_idx", "record_links_out_idx",
      "record_links_tags_idx"
    ]);
    const { method, unique, columns } = links.indexes.at(-1)!.config;
    expect({ method, unique }).toEqual({ method: "gin", unique: false });
    const dialect = new PgDialect();
    const filter = Reflect.get(syncSchema.schema.record_links, syncSchema.LINK_TAG_NAMES) as SQL;
    expect(columns.map((column) => dialect.sqlToQuery(column as SQL))).toEqual([dialect.sqlToQuery(filter)]);
    expect(links.columns.map(({ name }) => name)).not.toContain(syncSchema.LINK_TAG_NAMES);
  });
});
