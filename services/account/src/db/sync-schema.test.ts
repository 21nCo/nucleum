import { is } from "drizzle-orm";
import { getTableConfig, PgTable, type PgColumn } from "drizzle-orm/pg-core";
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
  const generatedLinks = getTableConfig(generatedSchema.record_links);
  const deployedLinks = getTableConfig(syncSchema.schema.record_links);
  const indexShape = ({ config: { table, ...definition } }: (typeof deployedLinks.indexes)[number]) => ({
    ...definition, table: getTableConfig(table).name
  });

  it("adds only the tag index to the generated table", () => {
    expect(deployedLinks.name).toBe(generatedLinks.name);
    expect(deployedLinks.columns.map((column) => ({ name: column.name, ...columnShape(column) })))
      .toEqual(generatedLinks.columns.map((column) => ({ name: column.name, ...columnShape(column) })));
    expect(deployedLinks.primaryKeys.map((key) => key.columns.map(({ name }) => name)))
      .toEqual(generatedLinks.primaryKeys.map((key) => key.columns.map(({ name }) => name)));
    const [tagIndex, ...otherIndexes] = deployedLinks.indexes.map(indexShape).reverse();
    expect(otherIndexes.reverse()).toEqual(generatedLinks.indexes.map(indexShape));
    expect(tagIndex).toMatchObject({
      name: "record_links_tags_idx", method: "gin", unique: false, columns: [{ name: "tags" }]
    });
  });
});
