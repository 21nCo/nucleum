import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { ACCOUNT_AUTH_NAMESPACE } from "../auth/constants";
import { createAccountAuthPlugins } from "../auth/plugins";
import * as authfnTables from "../db/generated/authfn-schema";
import { run, startDisposablePostgres, waitUntil, type DisposablePostgres } from "./disposable-postgres";

/**
 * Verifies the AuthFn schema and migration history against AuthFn 0.10.0
 * `getSchema()` for the account plugin set (schema v3):
 *
 * - the checked-in Drizzle schema is what `authfn:generate` produces today,
 *   and it maps every getSchema() table, column, index, unique constraint and
 *   foreign key, and nothing else, with the `nucleus_account` prefix;
 * - the history only adds (no DROP, TRUNCATE, DELETE, UPDATE, RENAME or
 *   ALTER COLUMN statement);
 * - in one disposable loopback PostgreSQL container, `authfn:migrate` builds
 *   exactly that schema on a fresh database and on a database that
 *   `drizzle-kit push` built from the v2 schema with rows in it (the rows stay
 *   intact and the new columns are NULL, as AuthFn declares no default), a
 *   second run applies nothing, a run stopped mid-history leaves nothing
 *   behind and the next run completes, and two concurrent runs both succeed
 *   and journal each migration once.
 */
const serviceDir = fileURLToPath(new URL("../..", import.meta.url));
const generatedFile = "src/db/generated/authfn-schema.ts";
const v2SchemaFile = "src/testing/fixtures/authfn-schema-v2.ts";
const journal = "drizzle.__drizzle_migrations_authfn";
const { accountAuthfnV3Plugins, authfnSchemaSource } = (await import(
  pathToFileURL(path.join(serviceDir, "superfunctions.config.mjs")).href
)) as {
  accountAuthfnV3Plugins: () => { name: string }[];
  authfnSchemaSource: { getSchema: () => { version: number; schemas: unknown[] } };
};
const authfnSchema = authfnSchemaSource.getSchema();
const migrationsFolder = path.join(serviceDir, "drizzle/authfn");
const migrations = readMigrationFiles({ migrationsFolder });

assert.equal(authfnSchema.version, 3, "The AuthFn schema source is not AuthFn schema v3");
assert.deepEqual(
  accountAuthfnV3Plugins().map((plugin) => plugin.name),
  createAccountAuthPlugins().map((plugin) => plugin.name),
  "accountAuthfnV3Plugins() does not list the plugins of createAccountAuthPlugins()"
);

const snake = (value: string) => value.replace(/[A-Z]/g, "_$&").toLowerCase();
const physicalName = (modelName: string) => `${snake(ACCOUNT_AUTH_NAMESPACE)}_${snake(modelName)}`;
const sorted = (values: Iterable<string>) => [...values].sort((a, b) => a.localeCompare(b));

type Field = {
  type: string;
  required?: boolean;
  unique?: boolean;
  fieldName?: string;
  dateStorageType?: string;
  references?: { model: string; field: string };
};
type Table = {
  modelName: string;
  fields: Record<string, Field>;
  indexes?: { name: string; fields: string[]; unique?: boolean }[];
  constraints?: unknown[];
};

function pgType(table: string, column: string, field: Field): string {
  if (field.type === "date") {
    assert.equal(field.dateStorageType, "timestamptz", `${table}.${column} is not a timestamptz date`);
    return "timestamp with time zone";
  }
  const type = ({ string: "text", number: "integer", boolean: "boolean", json: "json" } as Record<string, string>)[field.type];
  assert(type, `${table}.${column} has an unmapped AuthFn type ${field.type}`);
  return type;
}

/** Rows `table|...` every catalog must contain exactly, derived from `getSchema()`. */
const expected = {
  tables: new Set<string>(),
  columns: new Set<string>(),
  unique: new Set<string>(),
  foreignKeys: new Set<string>(),
  indexes: new Set<string>()
};
const tables = authfnSchema.schemas as Table[];
for (const table of tables) {
  const name = physicalName(table.modelName);
  const columnOf = (model: Table, key: string) => model.fields[key]?.fieldName ?? snake(key);
  expected.tables.add(name);
  assert.deepEqual(table.constraints ?? [], [], `${name} declares table constraints the generator does not render`);
  for (const [key, field] of Object.entries(table.fields)) {
    const column = columnOf(table, key);
    expected.columns.add(`${name}|${column}|${pgType(name, column, field)}|${field.required ? "NO" : "YES"}`);
    if (field.unique) expected.unique.add(`${name}|${column}`);
    if (field.references) {
      const target = tables.find((candidate) => candidate.modelName === field.references?.model);
      assert(target, `${name}.${column} references an unknown model ${field.references.model}`);
      expected.foreignKeys.add(`${name}|${column}|${physicalName(target.modelName)}|${columnOf(target, field.references.field)}`);
    }
  }
  for (const index of table.indexes ?? [])
    expected.indexes.add(
      `${name}|${index.name}|${index.unique ? "unique" : "plain"}|${index.fields.map((key) => columnOf(table, key)).join(",")}`
    );
}

// The checked-in schema is the generator's output and maps getSchema() exactly.
const output = mkdtempSync(path.join(tmpdir(), "authfn-schema-"));
try {
  run("npx", ["superfunctions", "generate-schema", "--config", "./superfunctions.config.mjs", "--library", "authfn",
    "--adapter", "drizzle", "--output", output, "--force"], { cwd: serviceDir });
  assert.equal(
    readFileSync(path.join(output, "authfn-schema.ts"), "utf8"),
    readFileSync(path.join(serviceDir, generatedFile), "utf8"),
    `${generatedFile} is stale; run npm run authfn:generate`
  );
} finally {
  rmSync(output, { recursive: true, force: true });
}

/** Postgres stores identifiers truncated to 63 bytes (NAMEDATALEN - 1), on push and on migrate alike. */
const pgName = (name: string) => Buffer.from(name).subarray(0, 63).toString();

const generated = { tables: new Set<string>(), columns: new Set<string>(), unique: new Set<string>(),
  foreignKeys: new Set<string>(), indexes: new Set<string>(), named: new Set<string>() };
for (const table of Object.values(authfnTables).map((value) => getTableConfig(value as PgTable))) {
  generated.tables.add(table.name);
  for (const column of table.columns) {
    generated.columns.add(`${table.name}|${column.name}|${column.getSQLType()}|${column.notNull ? "NO" : "YES"}`);
    if (column.isUnique) {
      generated.unique.add(`${table.name}|${column.name}`);
      generated.named.add(`unique|${table.name}|${pgName(column.uniqueName ?? "")}|${column.name}`);
    }
    if (column.primary) generated.named.add(`primary|${table.name}|${table.name}_pkey|${column.name}`);
  }
  for (const foreignKey of table.foreignKeys) {
    const reference = foreignKey.reference();
    const row = `${table.name}|${reference.columns.map((column) => column.name).join(",")}|${getTableConfig(reference.foreignTable).name}|${reference.foreignColumns.map((column) => column.name).join(",")}`;
    generated.foreignKeys.add(row);
    const [, columns, foreignTable, foreignColumns] = row.split("|");
    generated.named.add(`foreign|${table.name}|${pgName(foreignKey.getName())}|${columns}|${foreignTable}|${foreignColumns}`);
  }
  for (const index of table.indexes)
    generated.indexes.add(
      `${table.name}|${index.config.name}|${index.config.unique ? "unique" : "plain"}|${index.config.columns.map((column) => (column as { name: string }).name).join(",")}`
    );
}
for (const key of ["tables", "columns", "unique", "foreignKeys", "indexes"] as const)
  assert.deepEqual(sorted(generated[key]), sorted(expected[key]), `${generatedFile} ${key} do not match getSchema()`);

// The history only adds.
assert.equal(
  readdirSync(migrationsFolder).filter((file) => file.endsWith(".sql")).length,
  migrations.length,
  "drizzle/authfn holds a SQL file the journal does not list"
);
for (const file of readdirSync(migrationsFolder).filter((name) => name.endsWith(".sql"))) {
  const statements = readFileSync(path.join(migrationsFolder, file), "utf8").replace(/--.*$/gm, "");
  const destructive = statements.match(/\b(DROP|TRUNCATE|DELETE\s+FROM|RENAME|ALTER\s+COLUMN)\b|(?<!\bON\s)\bUPDATE\b/i);
  assert.equal(destructive, null, `${file} contains a destructive statement: ${destructive?.[0]}`);
}

interface Database {
  name: string;
  sql(input: string): string;
  rows(input: string): string[];
  migrate(): Promise<{ status: number | null; output: string }>;
}

function database(pg: DisposablePostgres, name: string): Database {
  run(pg.docker, ["exec", pg.container, "createdb", "-U", "postgres", name]);
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: pg.url(name) };
  delete env.AUTHFN_DEPLOY_ENVIRONMENT;
  delete env.AUTHFN_DEV_ROOT_CA_PEM;
  const sql = (input: string) => pg.sql(name, input);
  return {
    name,
    sql,
    rows: (input) => sorted(sql(input).split("\n").filter(Boolean)),
    migrate: () =>
      new Promise((resolve, reject) => {
        const child = spawn("npm", ["run", "--silent", "authfn:migrate"], {
          cwd: serviceDir,
          env,
          shell: process.platform === "win32"
        });
        let output = "";
        child.stdout.on("data", (chunk) => (output += chunk));
        child.stderr.on("data", (chunk) => (output += chunk));
        child.on("error", reject);
        child.on("close", (status) => resolve({ status, output }));
      })
  };
}

async function migrate(db: Database): Promise<void> {
  const result = await db.migrate();
  assert.equal(result.status, 0, `${db.name}: authfn:migrate failed:\n${result.output}`);
}

const journalCount = (db: Database) => Number(db.sql(`SELECT count(*) FROM ${journal}`));

/** Asserts the database holds exactly the getSchema() AuthFn schema and every migration once. */
function assertSchema(db: Database): void {
  const like = String.raw`LIKE 'nucleus\_account\_%'`;
  assert.deepEqual(
    db.rows("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"),
    sorted(expected.tables),
    `${db.name}: AuthFn tables do not match getSchema()`
  );
  assert.deepEqual(
    db.rows(`SELECT table_name || '|' || column_name || '|' || data_type || '|' || is_nullable
      FROM information_schema.columns WHERE table_schema = 'public' AND table_name ${like}`),
    sorted(expected.columns),
    `${db.name}: AuthFn columns do not match getSchema()`
  );
  assert.deepEqual(
    db.rows(String.raw`SELECT t.relname || '|' || i.relname || '|' || CASE WHEN x.indisunique THEN 'unique' ELSE 'plain' END
        || '|' || string_agg(a.attname, ',' ORDER BY k.ord)
      FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid
      CROSS JOIN LATERAL unnest(x.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
      WHERE t.relname ${like} AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = x.indexrelid)
      GROUP BY t.relname, i.relname, x.indisunique`),
    sorted(expected.indexes),
    `${db.name}: AuthFn indexes do not match getSchema()`
  );
  assert.deepEqual(
    db.rows(String.raw`SELECT CASE c.contype WHEN 'u' THEN 'unique' WHEN 'p' THEN 'primary' ELSE 'foreign' END
        || '|' || t.relname || '|' || c.conname || '|' || string_agg(a.attname, ',' ORDER BY k.ord)
        || CASE WHEN c.contype = 'f' THEN '|' || ft.relname || '|' || (
          SELECT string_agg(fa.attname, ',' ORDER BY fk.ord) FROM unnest(c.confkey) WITH ORDINALITY fk(attnum, ord)
          JOIN pg_attribute fa ON fa.attrelid = c.confrelid AND fa.attnum = fk.attnum) ELSE '' END
      FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid LEFT JOIN pg_class ft ON ft.oid = c.confrelid
      CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
      WHERE c.contype IN ('u', 'p', 'f') AND t.relname ${like} GROUP BY c.contype, t.relname, c.conname, ft.relname, c.confkey, c.confrelid`),
    sorted(generated.named),
    `${db.name}: AuthFn unique, primary key and foreign key constraints do not match the generated schema`
  );
  assert.equal(journalCount(db), migrations.length, `${db.name}: the AuthFn journal does not list each migration once`);
}

/** Builds the v2 schema with `drizzle-kit push`, as `db:push` did, and stores sample rows. */
function pushV2WithRows(pg: DisposablePostgres, db: Database): string[] {
  run("npx", ["drizzle-kit", "push", "--dialect", "postgresql", "--schema", v2SchemaFile, "--url", pg.url(db.name), "--force"],
    { cwd: serviceDir });
  assert.deepEqual(
    db.rows(`SELECT column_name FROM information_schema.columns
      WHERE table_name = 'nucleus_account_two_factor_enrollments' AND column_name IN ('failed_attempt_count', 'locked_until')`),
    [],
    `${db.name}: the pushed v2 schema already has the v3 columns`
  );
  db.sql(`
    INSERT INTO nucleus_account_two_factor_enrollments
      (id, user_id, secret_encrypted, confirmed_at, last_used_counter, created_at, updated_at)
    VALUES
      ('enrollment-1', 'user-1', 'test-encrypted-totp-secret-1', '2026-01-02T03:04:05Z', 7, '2026-01-01T00:00:00Z', '2026-01-02T03:04:05Z'),
      ('enrollment-2', 'user-2', 'test-encrypted-totp-secret-2', NULL, NULL, '2026-01-03T00:00:00Z', '2026-01-03T00:00:00Z');
    INSERT INTO nucleus_account_otp_challenges
      (id, email, purpose, code_hash, attempt_count, delivery_metadata, expires_at, consumed_at, created_at, updated_at)
    VALUES
      ('challenge-1', 'person@example.test', 'sign-in', 'test-code-hash-1', 2, '{"channel":"email"}', '2026-01-01T00:10:00Z', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:01:00Z'),
      ('challenge-2', 'person@example.test', 'verify-email', 'test-code-hash-2', 0, NULL, '2026-01-01T00:20:00Z', '2026-01-01T00:05:00Z', '2026-01-01T00:02:00Z', '2026-01-01T00:05:00Z');`);
  return sampleRows(db);
}

/** The sample rows' v2 columns. */
function sampleRows(db: Database): string[] {
  return db.rows(`
    SELECT 'enrollment|' || json_build_object('id', id, 'user_id', user_id, 'secret_encrypted', secret_encrypted,
      'confirmed_at', confirmed_at, 'last_used_counter', last_used_counter, 'created_at', created_at, 'updated_at', updated_at)
      FROM nucleus_account_two_factor_enrollments
    UNION ALL
    SELECT 'challenge|' || json_build_object('id', id, 'email', email, 'purpose', purpose, 'code_hash', code_hash,
      'attempt_count', attempt_count, 'delivery_metadata', delivery_metadata, 'expires_at', expires_at,
      'consumed_at', consumed_at, 'created_at', created_at, 'updated_at', updated_at)
      FROM nucleus_account_otp_challenges`);
}

function assertRowsKept(db: Database, before: string[]): void {
  assert.deepEqual(sampleRows(db), before, `${db.name}: the sample rows changed`);
  assert.equal(
    db.sql(`SELECT count(*) FROM nucleus_account_two_factor_enrollments
      WHERE failed_attempt_count IS NOT NULL OR locked_until IS NOT NULL`),
    "0",
    `${db.name}: the new two-factor columns are not NULL on existing rows`
  );
}

/** Runs `authfn:migrate` again and asserts it applies nothing. */
async function assertSecondRunAppliesNothing(db: Database): Promise<void> {
  const catalog = () =>
    db.rows(`SELECT table_name || '|' || column_name FROM information_schema.columns WHERE table_schema = 'public'
      UNION ALL SELECT indexname FROM pg_indexes WHERE schemaname = 'public'
      UNION ALL SELECT 'journal|' || id || '|' || hash FROM ${journal}`);
  const before = catalog();
  await migrate(db);
  assert.deepEqual(catalog(), before, `${db.name}: a second authfn:migrate run changed the database`);
}

const pg = await startDisposablePostgres();
try {
  // A fresh database.
  const fresh = database(pg, "fresh");
  await migrate(fresh);
  assertSchema(fresh);
  await assertSecondRunAppliesNothing(fresh);
  console.log(`fresh: ${migrations.length} AuthFn migrations build ${expected.tables.size} tables, ` +
    `${expected.columns.size} columns and ${expected.indexes.size} indexes matching getSchema(); a second run applies nothing`);

  // A database `db:push` built at v2, with rows.
  const pushed = database(pg, "pushed_v2");
  const rows = pushV2WithRows(pg, pushed);
  await migrate(pushed);
  assertSchema(pushed);
  assertRowsKept(pushed, rows);
  await assertSecondRunAppliesNothing(pushed);
  console.log(`pushed_v2: the history upgrades a db:push v2 database to v3 and keeps its ${rows.length} sample rows`);

  // A run stopped mid-history: its migration transaction has run 0000 when it
  // blocks on the journal insert, and is then terminated.
  const stopped = database(pg, "stopped");
  stopped.sql(`CREATE SCHEMA drizzle;
    CREATE TABLE ${journal} (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint);`);
  const holder = spawn(pg.docker, ["exec", "-i", pg.container, "psql", "-U", "postgres", "-d", stopped.name, "-v", "ON_ERROR_STOP=1", "-At"]);
  let held = "";
  holder.stdout.on("data", (chunk) => (held += chunk));
  holder.stdin.write(`BEGIN; LOCK TABLE ${journal} IN EXCLUSIVE MODE; SELECT 'journal-locked';\n`);
  assert(await waitUntil(() => held.includes("journal-locked"), 119), "stopped: the journal lock was not taken");
  const interrupted = stopped.migrate();
  const blocked = () =>
    stopped.sql(`SELECT pid FROM pg_stat_activity WHERE datname = '${stopped.name}' AND wait_event_type = 'Lock'
      AND query ILIKE 'insert into%__drizzle_migrations_authfn%'`);
  assert(await waitUntil(() => blocked() !== "", 239), "stopped: authfn:migrate did not reach the journal insert");
  // Tables created in the blocked transaction are invisible here, but it holds
  // an exclusive lock on each of them.
  assert(
    Number(stopped.sql(`SELECT count(*) FROM pg_locks
      WHERE pid = ${blocked()} AND locktype = 'relation' AND mode = 'AccessExclusiveLock'`)) >= expected.tables.size,
    "stopped: the blocked run had not created the 0000 tables in its transaction"
  );
  stopped.sql(`SELECT pg_terminate_backend(${blocked()})`);
  const result = await interrupted;
  assert.notEqual(result.status, 0, "stopped: authfn:migrate succeeded although its connection was terminated");
  holder.stdin.end("COMMIT;\n");
  await new Promise((resolve) => holder.on("close", resolve));
  assert.deepEqual(stopped.rows("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"), [],
    "stopped: the terminated run left tables behind");
  assert.equal(journalCount(stopped), 0, "stopped: the terminated run left journal rows");
  await migrate(stopped);
  assertSchema(stopped);
  console.log("stopped: a run terminated mid-history leaves nothing behind and the next run completes");

  // Two concurrent runs on a fresh database.
  const concurrent = database(pg, "concurrent");
  const results = await Promise.all([concurrent.migrate(), delay(50).then(() => concurrent.migrate())]);
  for (const [index, outcome] of results.entries())
    assert.equal(outcome.status, 0, `concurrent: authfn:migrate run ${index + 1} failed:\n${outcome.output}`);
  assertSchema(concurrent);
  console.log("concurrent: two simultaneous runs both succeed and journal each migration once");
} finally {
  pg.stop();
}
