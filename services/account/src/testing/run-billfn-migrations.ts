import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getSchema } from "@billfn/core";
import { getTableName, type Table } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as authfnTables from "../db/generated/authfn-schema";
import * as billfnTables from "../db/generated/billfn/billfn-schema";
import { onInterrupt, run, startDisposablePostgres, type DisposablePostgres } from "./disposable-postgres";
import { assertDiscountTierMigration } from "./discount-tier-migration";
import { assertGeneratedSchemaCurrent } from "./generated-schema";

/**
 * Verifies the BillFn schema and migration history against the pinned
 * `@billfn/core` `getSchema()` (schema version 7, 17 tables): the checked-in
 * Drizzle schema is the generator's current output and maps every BillFn
 * table under the `billfn` prefix `createBillFn({ namespace: 'billfn' })`
 * uses. Then, in one disposable PostgreSQL container (loopback only, an
 * ephemeral host port and a per-run random password), it applies
 * `billfn:migrate` and `authfn:migrate`, the two histories of the regional
 * account database, in both orders and twice each. Each history keeps its own
 * journal, so every migration applies once, and the BillFn columns,
 * nullability, field-level unique keys and declared indexes must equal
 * `getSchema()` exactly. A unique `id` is the table's primary key: Postgres
 * folds the generator's duplicate unique constraint into it. A repeated webhook receipt for one provider event is
 * refused, which BillFn's webhook ingress relies on to record an event once.
 */
const serviceDir = fileURLToPath(new URL("../..", import.meta.url));
const generatedFile = "src/db/generated/billfn/billfn-schema.ts";
const billfnSchema = getSchema({ namespace: "billfn" });
const billfnHistory = {
  migrationsFolder: path.join(serviceDir, "drizzle/billfn"),
  migrationsSchema: "drizzle",
  migrationsTable: "__drizzle_migrations_billfn"
};
const billfnMigrations = readMigrationFiles(billfnHistory).length;
const schemaSixMigrations = 3;
const historyLength = (folder: string) => readMigrationFiles({ migrationsFolder: path.join(serviceDir, folder) }).length;
const authfnMigrations = historyLength("drizzle/authfn");

assert.equal(billfnSchema.version, 7, "@billfn/core is not at BillFn schema version 7");
assert.equal(billfnSchema.schemas.length, 17, "@billfn/core does not declare 17 BillFn tables");

const tableName = (modelName: string) => `billfn_${modelName.replace(/[A-Z]/g, "_$&").toLowerCase()}`;
const columnType = { string: "text", number: "integer", boolean: "boolean", json: "json" } as const;
const byName = (a: string, b: string) => a.localeCompare(b);

/** The catalog rows `table|...` the migrated database must hold exactly, derived from `getSchema()`. */
const expected = { columns: new Set<string>(), unique: new Set<string>(), indexes: new Set<string>() };
for (const { modelName, fields, indexes = [], constraints = [] } of billfnSchema.schemas) {
  const table = tableName(modelName);
  assert.equal(constraints.length, 0, `${table} declares constraints the generator does not render`);
  for (const [field, { type, required, unique }] of Object.entries(fields)) {
    assert(type in columnType, `${table}.${field} has an unmapped BillFn type ${type}`);
    expected.columns.add(`${table}|${field}|${columnType[type as keyof typeof columnType]}|${required ? "NO" : "YES"}`);
    if (unique) expected.unique.add(`${table}|${field}`);
  }
  for (const index of indexes)
    expected.indexes.add(`${table}|${index.name}|${index.unique ? "unique" : "plain"}|${index.fields.join(",")}`);
}

assertGeneratedSchemaCurrent(serviceDir, "billfn", generatedFile);
assert.deepEqual(
  Object.values(billfnTables).map((table) => getTableName(table as Table)).sort(byName),
  billfnSchema.schemas.map((table) => tableName(table.modelName)).sort(byName),
  "Generated BillFn tables do not match getSchema()"
);

/** Catalog reads of the BillFn tables, one `table|...` row per column, unique or primary key, or plain index. */
const catalog = {
  columns: String.raw`SELECT table_name || '|' || column_name || '|' || data_type || '|' || is_nullable
    FROM information_schema.columns WHERE table_schema = 'public' AND table_name LIKE 'billfn\_%'`,
  unique: String.raw`SELECT t.relname || '|' || string_agg(a.attname, ',' ORDER BY k.ord)
    FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
    CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
    WHERE c.contype IN ('u', 'p') AND t.relname LIKE 'billfn\_%' GROUP BY t.relname, c.conname`,
  indexes: String.raw`SELECT t.relname || '|' || i.relname || '|' || CASE WHEN x.indisunique THEN 'unique' ELSE 'plain' END
      || '|' || string_agg(a.attname, ',' ORDER BY k.ord)
    FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid
    CROSS JOIN LATERAL unnest(x.indkey) WITH ORDINALITY k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
    WHERE t.relname LIKE 'billfn\_%' AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = x.indexrelid)
    GROUP BY t.relname, i.relname, x.indisunique`
} as const;

/** Prepares a real Drizzle journal through 0002 using the checked-in BillFn SQL. */
async function migrateThroughSchemaSix(databaseUrl: string): Promise<void> {
  const journalPath = "meta/_journal.json";
  const journal = JSON.parse(readFileSync(path.join(billfnHistory.migrationsFolder, journalPath), "utf8")) as {
    entries: { tag: string }[];
  };
  const entries = journal.entries.slice(0, schemaSixMigrations);
  assert.equal(entries.at(-1)?.tag, "0002_billing_discount_tiers");

  const prefix = mkdtempSync(path.join(tmpdir(), "billfn-schema-six-"));
  const removePrefix = () => rmSync(prefix, { recursive: true, force: true });
  const unregister = onInterrupt(removePrefix);
  try {
    mkdirSync(path.join(prefix, "meta"));
    for (const { tag } of entries) {
      const migration = `${tag}.sql`;
      copyFileSync(path.join(billfnHistory.migrationsFolder, migration), path.join(prefix, migration));
    }
    writeFileSync(path.join(prefix, journalPath), JSON.stringify({ ...journal, entries }));

    const client = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
    try {
      await migrate(drizzle(client), { ...billfnHistory, migrationsFolder: prefix });
    } finally {
      await client.end({ timeout: 5 });
    }
  } finally {
    unregister();
    removePrefix();
  }
}

/** Applies schema 6 from the checked-in history, then upgrades it through the account migration entry point. */
async function assertSchemaSixUpgrade(pg: DisposablePostgres): Promise<void> {
  const database = "billfn_schema_six_upgrade";
  run(pg.docker, ["exec", pg.container, "createdb", "-U", "postgres", database]);
  const databaseUrl = pg.url(database);
  const sql = (input: string) => pg.sql(database, input);
  await migrateThroughSchemaSix(databaseUrl);

  const journalCount = () => sql("SELECT count(*) FROM drizzle.__drizzle_migrations_billfn");
  const tableCount = () => sql(String.raw`SELECT count(*) FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name LIKE 'billfn\_%'`);
  assert.equal(journalCount(), String(schemaSixMigrations));
  assert.equal(tableCount(), "16");
  sql(`INSERT INTO billfn_refunds (id, "billingAccountId", provider, mode, "operationStatus", status, amount, currency, "createdAt", "updatedAt")
    VALUES ('test-refund', 'test-account', 'dodo', 'custom', 'applied', 'succeeded', 500, 'USD', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    INSERT INTO billfn_reconciliation_jobs (id, kind, status, attempts, provider, "createdAt", "updatedAt")
    VALUES ('test-job', 'notification-history-backfill', 'pending', 1, 'dodo', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    INSERT INTO billing_discount_tiers (user_id, tier) VALUES ('test-user', 35);`);

  const readSeededRows = () => sql(`SELECT to_jsonb(refund) - ARRAY['clientAction', 'dispatchReference', 'idempotencyKey', 'reservationId']
    FROM billfn_refunds AS refund WHERE id = 'test-refund';
    SELECT to_jsonb(job) - 'deferredHistoryRetry' FROM billfn_reconciliation_jobs AS job WHERE id = 'test-job';
    SELECT to_jsonb(discount) FROM billing_discount_tiers AS discount WHERE user_id = 'test-user';`);
  const before = readSeededRows();
  assert.equal(before.split("\n").length, 3);

  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: databaseUrl };
  delete env.AUTHFN_DEPLOY_ENVIRONMENT;
  for (const script of ["billfn:migrate", "billfn:migrate"])
    run("npm", ["run", "--silent", script], { cwd: serviceDir, env, secrets: [pg.password] });

  assert.equal(journalCount(), String(billfnMigrations));
  assert.equal(tableCount(), "17");
  for (const kind of ["columns", "unique", "indexes"] as const) {
    const actual = new Set(sql(catalog[kind]).split("\n").filter(Boolean));
    assert.deepEqual(actual, expected[kind], `${database}: BillFn ${kind} do not match getSchema()`);
  }
  assert.equal(readSeededRows(), before, `${database}: the upgrade changed existing billing rows`);
  console.log(`${database}: schema 6 upgraded to all 17 tables and kept the existing refund, reconciliation job and discount tier`);
}

const pg = await startDisposablePostgres();
try {
  for (const order of [["billfn:migrate", "authfn:migrate"], ["authfn:migrate", "billfn:migrate"]] as const) {
    const database = order[0].replace(":migrate", "_first");
    run(pg.docker, ["exec", pg.container, "createdb", "-U", "postgres", database]);
    const sql = (input: string): string => pg.sql(database, input);
    const rows = (input: string): Set<string> => new Set(sql(input).split("\n").filter(Boolean));
    const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: pg.url(database) };
    delete env.AUTHFN_DEPLOY_ENVIRONMENT;
    for (const script of [...order, ...order])
      run("npm", ["run", "--silent", script], { cwd: serviceDir, env, secrets: [pg.password] });

    assert.equal(sql("SELECT count(*) FROM drizzle.__drizzle_migrations_billfn"), String(billfnMigrations));
    assert.equal(sql("SELECT count(*) FROM drizzle.__drizzle_migrations_authfn"), String(authfnMigrations));
    const tables = rows("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'");
    for (const table of Object.values(authfnTables)) {
      const name = getTableName(table as Table);
      assert(tables.has(name), `${database}: AuthFn table ${name} is missing`);
    }
    for (const kind of ["columns", "unique", "indexes"] as const)
      assert.deepEqual(rows(catalog[kind]), expected[kind], `${database}: BillFn ${kind} do not match getSchema()`);

    const receipt = `INSERT INTO billfn_webhook_receipts (id, provider, "providerEventId", "eventType", "rawPayload", "signatureVerified", "createdAt")
      VALUES (gen_random_uuid()::text, 'test-provider', 'test-event', 'test.event', '{}', true, 'test-time');`;
    sql(receipt);
    assert.throws(() => sql(receipt), /webhook_receipts_provider_event_idx/, `${database}: a repeated webhook receipt was stored twice`);

    console.log(
      `${database}: ${order.join(" then ")}, ${billfnMigrations} BillFn and ${authfnMigrations} AuthFn migrations, ` +
        `${expected.columns.size} columns, ${expected.unique.size} unique keys and ${expected.indexes.size} indexes match getSchema()`
    );
  }
  await assertSchemaSixUpgrade(pg);
  await assertDiscountTierMigration(pg, serviceDir);
} finally {
  pg.stop();
}
