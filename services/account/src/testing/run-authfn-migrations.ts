import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { ACCOUNT_AUTH_NAMESPACE } from "../auth/constants";
import {
  AUTHFN_MIGRATION_LOCK_KEY,
  openAuthfnMigrationClient,
  parseAuthfnDatabaseUrl,
  prepareAuthfnMigrationSession
} from "../db/authfn-migration-client";
import { createAccountAuthPlugins } from "../auth/plugins";
import * as authfnTables from "../db/generated/authfn-schema";
import * as authfnV2Tables from "./fixtures/authfn-schema-v2";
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
 *   second run applies nothing, a run that waits on the advisory lock past
 *   `lock_timeout` exits nonzero without changing anything and the next run
 *   completes, a run whose session (the one holding the advisory lock) is
 *   terminated mid-history rolls back and the next run completes, and two
 *   overlapping runs (the second shown waiting on the advisory lock) both
 *   succeed and journal each migration once;
 * - on a `db:push` v2 database, a run held after its last statement locks
 *   only the two tables v3 changes, so sign-in session writes go on, and a
 *   statement that outlasts `statement_timeout` fails the run, which changes
 *   nothing, and the next run completes;
 * - on a `db:push` v2 database whose role owns a schema first on the default
 *   `search_path`, the run upgrades `public` and leaves that schema empty;
 *   when the v2 store is in that schema, or in any schema but `public`, the
 *   run is refused naming it, before the advisory lock and any DDL;
 * - a migration session that is not connected to the parsed database as the
 *   parsed user (or is unencrypted where TLS is expected) stops before the
 *   advisory lock and before any DDL.
 *
 * Pass case names (`fresh`, `pushed_v2`, `pushed_locks`, `statement_timeout`,
 * `lock_held`, `stopped`, `concurrent`, `role_schema`, `role_schema_pushed`,
 * `session_target`) to
 * run only those cases.
 */
const serviceDir = fileURLToPath(new URL("../..", import.meta.url));
const generatedFile = "src/db/generated/authfn-schema.ts";
const v2SchemaFile = "src/testing/fixtures/authfn-schema-v2.ts";
const journal = "drizzle.__drizzle_migrations_authfn";
const lockKey = AUTHFN_MIGRATION_LOCK_KEY;
/**
 * The `authfn:migrate` package script (`tsx scripts/authfn-migrate.ts`), run
 * by this Node executable with tsx as an import hook, so no command is looked
 * up on `PATH`.
 */
const migrateScript = "scripts/authfn-migrate.ts";
assert.equal(
  (JSON.parse(readFileSync(path.join(serviceDir, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts["authfn:migrate"],
  `tsx ${migrateScript}`,
  "the authfn:migrate script no longer runs tsx scripts/authfn-migrate.ts"
);
/** How long one `authfn:migrate` run may take before the runner kills it as hung; above its 10 s lock_timeout and 30 s statement_timeout. */
const migrateDeadlineMs = 60_000;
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
  defaultValue?: unknown;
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
    assert.equal(field.defaultValue, undefined, `${name}.${column} declares a default the column rows do not map`);
    expected.columns.add(`${name}|${column}|${pgType(name, column, field)}|${field.required ? "NO" : "YES"}|`);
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

/** The checked-in schema is the generator's output and maps getSchema() exactly. */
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
    generated.columns.add(
      `${table.name}|${column.name}|${column.getSQLType()}|${column.notNull ? "NO" : "YES"}|${column.hasDefault ? "default" : ""}`
    );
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

/**
 * `sql` with every comment replaced by a space: `--` to the end of the line
 * (LF or CR) and (nested) block comments, outside single-quoted strings and
 * double-quoted identifiers. The body of a dollar-quoted string (`$$` or an
 * ASCII `$tag$`) is scanned the same way, as PostgreSQL runs a `DO` or
 * function body as SQL. Returns null for SQL it cannot read safely: a
 * non-ASCII character (which may continue an identifier), a backslash (an
 * escape string), an unterminated dollar quote, or a `$` that opens no such
 * dollar quote and is neither a parameter (`$1`) nor inside an identifier.
 */
function stripSqlComments(sql: string): string | null {
  if (sql.includes("\\") || /[^\x00-\x7f]/.test(sql)) return null;
  let result = "";
  let depth = 0;
  let quote = "";
  let bodyStart = 0;
  let lineComment = false;
  for (let index = 0; index < sql.length; index += 1) {
    const pair = sql.slice(index, index + 2);
    if (lineComment) {
      lineComment = sql[index] !== "\n" && sql[index] !== "\r";
      result += lineComment ? "" : sql[index];
    } else if (depth > 0) {
      if (pair === "/*" || pair === "*/") {
        depth += pair === "/*" ? 1 : -1;
        index += 1;
        result += depth === 0 ? " " : "";
      }
    } else if (quote) {
      const text = quotedText(sql, index, quote, bodyStart);
      if (text === null) return null;
      result += text;
      const closes = sql.startsWith(quote, index);
      index += closes ? quote.length - 1 : 0;
      quote = closes ? "" : quote;
    } else if (pair === "--") {
      lineComment = true;
      index += 1;
    } else if (pair === "/*") {
      depth = 1;
      index += 1;
    } else {
      const opening = openingQuote(sql, index);
      if (opening === null) return null;
      quote = opening;
      result += quote || sql[index];
      index += Math.max(quote.length - 1, 0);
      bodyStart = index + 1;
    }
  }
  return quote.length > 1 ? null : result;
}

/**
 * What the scan emits at `index` inside `quote`: a quoted character, nothing
 * inside a dollar quote, the closing quote (after a dollar quote's body with
 * its comments removed), or null when that body cannot be read.
 */
function quotedText(sql: string, index: number, quote: string, bodyStart: number): string | null {
  if (!sql.startsWith(quote, index)) return quote.length > 1 ? "" : sql[index];
  if (quote.length === 1) return quote;
  const body = stripSqlComments(sql.slice(bodyStart, index));
  return body === null ? null : body + quote;
}

const DOLLAR_TAG = /\$(?:[A-Za-z_]\w*)?\$/y;

/**
 * The quote that opens at `index` (`'`, `"`, `$$` or an ASCII `$tag$`), ""
 * for none, or null for a `$` the scan cannot read.
 */
function openingQuote(sql: string, index: number): string | null {
  if (sql[index] === "'" || sql[index] === '"') return sql[index];
  if (sql[index] !== "$" || /[\w$]/.test(sql[index - 1] ?? "") || /\d/.test(sql[index + 1] ?? "")) return "";
  DOLLAR_TAG.lastIndex = index;
  return DOLLAR_TAG.exec(sql)?.[0] ?? null;
}

const UNREADABLE = "SQL the check cannot read (non-ASCII, a backslash, a $ that opens no closed ASCII $tag$ quote, or dynamic EXECUTE)";
const DESTRUCTIVE = /\b(DROP|TRUNCATE|DELETE\s+FROM|RENAME|ALTER\s+COLUMN)\b|(?<!\bON\s)\bUPDATE\b/i;

/**
 * The first destructive keyword in `sql` once comments are removed (so a
 * comment can neither split one nor hold a false one), a note that it cannot
 * be read (including a dynamic `EXECUTE`, whose SQL is built at run time),
 * or null.
 */
function destructiveStatement(sql: string): string | null {
  const statements = stripSqlComments(sql);
  if (statements === null || /\bEXECUTE\b/i.test(statements)) return UNREADABLE;
  return DESTRUCTIVE.exec(statements)?.[0] ?? null;
}

for (const [statement, found] of [
  ["DELETE/**/FROM nucleus_account_users", "DELETE FROM"],
  ["DELETE -- keep\nFROM nucleus_account_users", "DELETE \nFROM"],
  ["DROP/* a /* nested */ comment */TABLE nucleus_account_users", "DROP"],
  ["/* DROP TABLE */ CREATE TABLE t (id text); -- DELETE FROM t", null],
  ["COMMENT ON TABLE t IS '-- DROP'; DROP INDEX i", "DROP"],
  ['CREATE TABLE "audit/*" (id int); DROP TABLE accounts', "DROP"],
  ['CREATE TABLE "audit--" (id int); DELETE FROM accounts', "DELETE FROM"],
  ["CREATE TABLE t (id text); -- note\rDROP TABLE t", "DROP"],
  ["SELECT $probe$ /* $probe$; DROP TABLE example", "DROP"],
  ["SELECT $$ -- $$; TRUNCATE example", "TRUNCATE"],
  ["CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1 $body$ LANGUAGE sql", null],
  ["SELECT col$x$ FROM t; DROP TABLE t", "DROP"],
  ["SELECT E'\\'/*'; DROP TABLE t", UNREADABLE],
  ["SELECT $\u00e9$ /* $\u00e9$; DROP TABLE t", UNREADABLE],
  ["SELECT 1 AS \u00e9$$, '$$/*'; DELETE/**/FROM t; -- */", UNREADABLE],
  ["SELECT 1 AS x$$, '$$/*'; DROP TABLE t; -- */", "DROP"],
  ["DO $$ BEGIN DELETE -- prune\nFROM t; END $$", "DELETE \nFROM"],
  ["DO $$ BEGIN ALTER TABLE t ALTER/**/COLUMN c TYPE bigint; END $$", "ALTER COLUMN"],
  ["DO $a$ BEGIN EXECUTE $b$ DELETE/**/FROM t $b$; END $a$", UNREADABLE],
  ["DO $$ BEGIN EXECUTE 'DELETE/**/FROM nucleus_account_users'; END $$;", UNREADABLE],
  ["DO $$ BEGIN RAISE NOTICE $m$it's$m$; DELETE/**/FROM t; END $$", "DELETE FROM"],
  ["DO $$ BEGIN DELETE/**/FROM t", UNREADABLE],
  ["DO $$ BEGIN ALTER TABLE t ADD CONSTRAINT c FOREIGN KEY (a) REFERENCES u(id); EXCEPTION WHEN duplicate_object THEN null; END $$;", null],
  [`SELECT $${"t".repeat(70)}$ /* $${"t".repeat(70)}$; DROP TABLE t`, "DROP"],
  ["SELECT $1 FROM t; DROP TABLE t", "DROP"],
  ["ALTER TABLE t ADD CONSTRAINT c FOREIGN KEY (a) REFERENCES u(id) ON UPDATE no action", null]
] as const)
  assert.equal(destructiveStatement(statement), found, `the no-DROP check misreads: ${statement}`);

/** The history only adds. */
assert.equal(
  readdirSync(migrationsFolder).filter((file) => file.endsWith(".sql")).length,
  migrations.length,
  "drizzle/authfn holds a SQL file the journal does not list"
);
for (const file of readdirSync(migrationsFolder).filter((name) => name.endsWith(".sql"))) {
  const destructive = destructiveStatement(readFileSync(path.join(migrationsFolder, file), "utf8"));
  assert.equal(destructive, null, `${file} contains a destructive statement: ${destructive}`);
}

interface Database {
  name: string;
  sql(input: string): string;
  rows(input: string): string[];
  /** Runs `authfn:migrate`; a run still going after `migrateDeadlineMs` is killed and reported with status null. */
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
        const child = spawn(process.execPath, ["--import", "tsx", migrateScript], {
          cwd: serviceDir,
          env,
          detached: process.platform !== "win32"
        });
        let output = "";
        const deadline = setTimeout(() => {
          output += `\nauthfn:migrate was still running after ${migrateDeadlineMs} ms and was killed`;
          if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        }, migrateDeadlineMs);
        child.stdout.on("data", (chunk) => (output += chunk));
        child.stderr.on("data", (chunk) => (output += chunk));
        child.on("error", (error) => {
          clearTimeout(deadline);
          reject(error);
        });
        child.on("close", (status) => {
          clearTimeout(deadline);
          resolve({ status, output });
        });
      })
  };
}

async function migrate(db: Database): Promise<void> {
  const result = await db.migrate();
  assert.equal(result.status, 0, `${db.name}: authfn:migrate failed:\n${result.output}`);
}

const journalCount = (db: Database) => Number(db.sql(`SELECT count(*) FROM ${journal}`));
/** Each migration of the history as its journal row `created_at|hash`. */
const expectedJournal = sorted(migrations.map((migration) => `${migration.folderMillis}|${migration.hash}`));

/** Asserts the database holds exactly the getSchema() AuthFn schema and every migration once. */
function assertSchema(db: Database): void {
  const like = String.raw`LIKE 'nucleus\_account\_%'`;
  assert.deepEqual(
    db.rows("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"),
    sorted(expected.tables),
    `${db.name}: AuthFn tables do not match getSchema()`
  );
  assert.deepEqual(
    db.rows(`SELECT table_name || '|' || column_name || '|' || data_type || '|' || is_nullable || '|' || coalesce(column_default, '')
      FROM information_schema.columns WHERE table_schema = 'public' AND table_name ${like}`),
    sorted(expected.columns),
    `${db.name}: AuthFn columns do not match getSchema()`
  );
  assert.deepEqual(
    db.rows(`SELECT t.relname || '|' || i.relname || '|' || CASE WHEN x.indisunique THEN 'unique' ELSE 'plain' END
        || '|' || string_agg(a.attname, ',' ORDER BY k.ord)
        || coalesce(' WHERE ' || pg_get_expr(x.indpred, x.indrelid), '')
      FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid
      CROSS JOIN LATERAL unnest(x.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
      WHERE t.relname ${like} AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = x.indexrelid)
      GROUP BY t.relname, i.relname, x.indisunique, pg_get_expr(x.indpred, x.indrelid)`),
    sorted(expected.indexes),
    `${db.name}: AuthFn indexes do not match getSchema()`
  );
  assert.deepEqual(
    db.rows(`SELECT CASE c.contype WHEN 'u' THEN 'unique' WHEN 'p' THEN 'primary' ELSE 'foreign' END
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
  assert.deepEqual(
    db.rows(`SELECT created_at || '|' || hash FROM ${journal}`),
    expectedJournal,
    `${db.name}: the AuthFn journal does not list each migration of the history once`
  );
}

/** The v2 fixture's tables, plain indexes and foreign keys as `v2Catalog` rows. */
const expectedV2Catalog = sorted(
  Object.values(authfnV2Tables).flatMap((value) => {
    const table = getTableConfig(value as PgTable);
    return [
      `table|${table.name}`,
      ...table.indexes.map((index) => `index|${table.name}|${pgName(index.config.name ?? "")}`),
      ...table.foreignKeys.map((foreignKey) => `foreign|${table.name}|${pgName(foreignKey.getName())}`)
    ];
  })
);

/** The `nucleus_account_` tables, their plain indexes and foreign keys in `schema` (a SQL expression naming it). */
const v2Catalog = (db: Database, schema: string) =>
  db.rows(`SELECT 'table|' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ${schema} AND c.relkind = 'r'
    UNION ALL SELECT 'index|' || t.relname || '|' || i.relname FROM pg_index x
      JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = ${schema} AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = x.indexrelid AND k.contype IN ('p', 'u'))
    UNION ALL SELECT 'foreign|' || t.relname || '|' || k.conname FROM pg_constraint k
      JOIN pg_class t ON t.oid = k.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = ${schema} AND k.contype = 'f'`).filter((row) => row.split("|")[1].startsWith("nucleus_account_"));

/**
 * Builds the v2 schema in `public` with `drizzle-kit push`, as `db:push` did,
 * checks it is complete (push reports a failed statement without failing),
 * and stores sample rows.
 */
function pushV2WithRows(pg: DisposablePostgres, db: Database): string[] {
  run("npx", ["drizzle-kit", "push", "--dialect", "postgresql", "--schema", v2SchemaFile, "--url", pg.url(db.name), "--force"],
    { cwd: serviceDir, secrets: [pg.password] });
  assert.deepEqual(v2Catalog(db, "'public'"), expectedV2Catalog, `${db.name}: drizzle-kit push built only part of the v2 schema`);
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

/** A psql session that holds a lock until it is released. */
interface LockHolder {
  pid: number;
  release(): Promise<void>;
}

/** Opens a psql session on `db`, runs `statement` (which takes a lock) and keeps the session open until released with `end`. */
async function holdLock(pg: DisposablePostgres, db: Database, statement: string, end = "COMMIT"): Promise<LockHolder> {
  const holder = spawn(pg.docker, ["exec", "-i", pg.container, "psql", "-U", "postgres", "-d", db.name, "-v", "ON_ERROR_STOP=1", "-At"]);
  let held = "";
  holder.stdout.on("data", (chunk) => (held += chunk));
  holder.stdin.write(`${statement}; SELECT 'lock-held|' || pg_backend_pid();\n`);
  assert(await waitUntil(() => held.includes("lock-held|"), 119), `${db.name}: the lock was not taken`);
  return {
    pid: Number(/lock-held\|(\d+)/.exec(held)?.[1]),
    release: async () => {
      holder.stdin.end(`${end};\n`);
      await new Promise((resolve) => holder.on("close", resolve));
    }
  };
}

/** Runs `step` for each item in order, one at a time: the cases share one container, and lock checks read its sessions. */
const inSequence = <T>(items: readonly T[], step: (item: T) => Promise<void>) =>
  items.reduce<Promise<void>>((previous, item) => previous.then(() => step(item)), Promise.resolve());

const publicTables = (db: Database) => db.rows("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'");
const advisoryHolders = (db: Database) =>
  db.rows(`SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted
    AND objid = (hashtext('${lockKey}')::bigint & 4294967295)::oid AND database = (SELECT oid FROM pg_database WHERE datname = '${db.name}')`);

/**
 * Starts `authfn:migrate` on `db` and stops it at a journal insert; returns
 * that run's backend pid. drizzle journals each migration right after its
 * statements, in the one migration transaction. `at: "first"` holds the
 * whole journal, so the run stops after 0000; `at: "last"` holds an
 * uncommitted journal row with the id the last insert takes (released by
 * rolling it back), so the run stops after every statement of the history.
 */
async function runHeldAtJournal(pg: DisposablePostgres, db: Database, at: "first" | "last") {
  db.sql(`CREATE SCHEMA drizzle;
    CREATE TABLE ${journal} (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint);`);
  const holder =
    at === "first"
      ? await holdLock(pg, db, `BEGIN; LOCK TABLE ${journal} IN EXCLUSIVE MODE`)
      : await holdLock(pg, db, `BEGIN; INSERT INTO ${journal} (id, hash) VALUES (${migrations.length}, 'held-journal-row')`, "ROLLBACK");
  const run = db.migrate();
  const blocked = () =>
    db.sql(`SELECT pid FROM pg_stat_activity WHERE datname = '${db.name}' AND wait_event_type = 'Lock'
      AND query ILIKE 'insert into%__drizzle_migrations_authfn%'`);
  assert(await waitUntil(() => blocked() !== "", 239), `${db.name}: authfn:migrate did not reach the journal insert`);
  return { holder, run, pid: blocked() };
}

/** A fresh database. */
async function freshCase(pg: DisposablePostgres): Promise<void> {
  const fresh = database(pg, "fresh");
  await migrate(fresh);
  assertSchema(fresh);
  await assertSecondRunAppliesNothing(fresh);
  console.log(`fresh: ${migrations.length} AuthFn migrations build ${expected.tables.size} tables, ` +
    `${expected.columns.size} columns and ${expected.indexes.size} indexes matching getSchema(); a second run applies nothing`);
}

/** A database `db:push` built at v2, with rows. */
async function pushedV2Case(pg: DisposablePostgres): Promise<void> {
  const pushed = database(pg, "pushed_v2");
  const rows = pushV2WithRows(pg, pushed);
  await migrate(pushed);
  assertSchema(pushed);
  assertRowsKept(pushed, rows);
  await assertSecondRunAppliesNothing(pushed);
  console.log(`pushed_v2: the history upgrades a db:push v2 database to v3 and keeps its ${rows.length} sample rows`);
}

/**
 * On a database `db:push` built at v2, the run is held at its journal insert,
 * after 0001 ran. Its backend then holds locks only on otp_challenges (the
 * new index) and two_factor_enrollments (the new columns): 0000 locks no
 * table whose indexes and foreign keys exist. Another session inserts a
 * sign-in session with a 1 s lock_timeout meanwhile, and the run completes.
 */
async function pushedLocksCase(pg: DisposablePostgres): Promise<void> {
  const pushed = database(pg, "pushed_locks");
  const rows = pushV2WithRows(pg, pushed);
  pushed.sql("INSERT INTO nucleus_account_users (id, created_at, updated_at) VALUES ('user-1', now(), now())");
  const { holder, run: held, pid } = await runHeldAtJournal(pg, pushed, "last");
  const locked = pushed.rows(String.raw`SELECT DISTINCT c.relname || '|' || l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
    WHERE l.pid = ${pid} AND l.granted AND c.relkind = 'r' AND c.relname LIKE 'nucleus\_account\_%'`);
  assert.deepEqual(
    locked,
    sorted(["nucleus_account_otp_challenges|ShareLock", "nucleus_account_two_factor_enrollments|AccessExclusiveLock"]),
    "pushed_locks: the held run locks AuthFn tables other than the ones v3 changes"
  );
  const started = Date.now();
  pushed.sql(`SET lock_timeout = '1s';
    INSERT INTO nucleus_account_sessions (id, user_id, token_hash, methods, expires_at, created_at, updated_at)
    VALUES ('session-1', 'user-1', 'test-session-token-hash', '["password"]', now() + interval '1 hour', now(), now());`);
  const inserted = Date.now() - started;
  await holder.release();
  const result = await held;
  assert.equal(result.status, 0, `pushed_locks: the held authfn:migrate run failed:\n${result.output}`);
  assertSchema(pushed);
  assertRowsKept(pushed, rows);
  console.log(`pushed_locks: mid-run the history locks only ${locked.join(", ")}; a session insert took ${inserted} ms`);
}

/**
 * A statement that outlasts `statement_timeout` (an event trigger stalls the
 * 0001 index build on a `db:push` v2 database): the run exits nonzero, the
 * database keeps its v2 schema and rows, and the next run completes.
 */
async function statementTimeoutCase(pg: DisposablePostgres): Promise<void> {
  const slow = database(pg, "statement_timeout");
  const rows = pushV2WithRows(pg, slow);
  const catalog = () =>
    slow.rows(`SELECT table_name || '|' || column_name FROM information_schema.columns WHERE table_schema = 'public'
      UNION ALL SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`);
  const before = catalog();
  slow.sql(`CREATE FUNCTION stall_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(600); END $$;
    CREATE EVENT TRIGGER stall_index_build ON ddl_command_start WHEN TAG IN ('CREATE INDEX') EXECUTE FUNCTION stall_ddl();`);
  const started = Date.now();
  const result = await slow.migrate();
  const ran = Date.now() - started;
  assert.notEqual(result.status, null, `statement_timeout: authfn:migrate ran until it was killed:\n${result.output}`);
  assert.notEqual(result.status, 0, "statement_timeout: authfn:migrate succeeded although a statement outlasted statement_timeout");
  assert.match(result.output, /statement timeout/i, `statement_timeout: authfn:migrate did not fail on statement_timeout:\n${result.output}`);
  assert.deepEqual(catalog(), before, "statement_timeout: the timed-out run changed the schema");
  if (slow.sql(`SELECT to_regclass('${journal}') IS NOT NULL`) === "t")
    assert.equal(journalCount(slow), 0, "statement_timeout: the timed-out run left journal rows");
  slow.sql("DROP EVENT TRIGGER stall_index_build; DROP FUNCTION stall_ddl();");
  await migrate(slow);
  assertSchema(slow);
  assertRowsKept(slow, rows);
  console.log(`statement_timeout: a stalled index build fails the run after ${ran} ms and changes nothing; the next run completes`);
}

/**
 * Another session holds the migration advisory lock: the run waits at most
 * `lock_timeout`, exits nonzero and changes nothing (the journal is read and
 * created only after the lock), and the next run completes once the lock is free.
 */
async function lockHeldCase(pg: DisposablePostgres): Promise<void> {
  const lockHeld = database(pg, "lock_held");
  const holder = await holdLock(pg, lockHeld, `BEGIN; SELECT pg_advisory_lock(hashtext('${lockKey}'))`);
  const started = Date.now();
  const result = await lockHeld.migrate();
  const waited = Date.now() - started;
  assert.notEqual(result.status, null, `lock_held: authfn:migrate waited on the advisory lock until it was killed:\n${result.output}`);
  assert.notEqual(result.status, 0, "lock_held: authfn:migrate succeeded although another session held the advisory lock");
  assert.match(result.output, /lock timeout/i, `lock_held: authfn:migrate did not fail on lock_timeout:\n${result.output}`);
  assert.deepEqual(publicTables(lockHeld), [], "lock_held: the timed-out run created tables");
  assert.equal(lockHeld.sql("SELECT count(*) FROM pg_namespace WHERE nspname = 'drizzle'"), "0",
    "lock_held: the timed-out run created the journal schema");
  await holder.release();
  await migrate(lockHeld);
  assertSchema(lockHeld);
  console.log(`lock_held: a run blocked on the advisory lock exits nonzero after ${waited} ms and changes nothing; the next run completes`);
}

/**
 * A run stopped mid-history: its migration transaction has run 0000 when it
 * blocks on the journal insert; its session, which holds the advisory lock,
 * is then terminated. The transaction rolls back, the lock is released, the
 * run exits nonzero without reconnecting, and the next run completes.
 */
async function stoppedCase(pg: DisposablePostgres): Promise<void> {
  const stopped = database(pg, "stopped");
  const { holder, run: interrupted, pid } = await runHeldAtJournal(pg, stopped, "first");
  assert.deepEqual(advisoryHolders(stopped), [pid], "stopped: the session applying the history does not hold the advisory lock");
  assert(
    Number(stopped.sql(`SELECT count(*) FROM pg_locks
      WHERE pid = ${pid} AND locktype = 'relation' AND mode = 'AccessExclusiveLock'`)) >= expected.tables.size,
    "stopped: the blocked run had not created the 0000 tables in its transaction"
  );
  stopped.sql(`SELECT pg_terminate_backend(${pid})`);
  const result = await interrupted;
  assert.notEqual(result.status, null, "stopped: authfn:migrate hung after its session was terminated and was killed");
  assert.notEqual(result.status, 0, "stopped: authfn:migrate succeeded although its session was terminated");
  await holder.release();
  assert.deepEqual(advisoryHolders(stopped), [], "stopped: the advisory lock outlived the terminated session");
  assert.deepEqual(publicTables(stopped), [], "stopped: the terminated run left tables behind");
  assert.equal(journalCount(stopped), 0, "stopped: the terminated run left journal rows");
  await migrate(stopped);
  assertSchema(stopped);
  console.log("stopped: terminating the session that holds the lock mid-history rolls the run back; the next run completes");
}

/**
 * Two overlapping runs on a fresh database: the first is held mid-history
 * (holding the advisory lock), the second is shown waiting on that lock in
 * `pg_locks`, and once the first is released both succeed and the journal
 * lists each migration once.
 */
async function concurrentCase(pg: DisposablePostgres): Promise<void> {
  const concurrent = database(pg, "concurrent");
  const { holder, run: first, pid } = await runHeldAtJournal(pg, concurrent, "first");
  const second = concurrent.migrate();
  const waiters = () =>
    concurrent.rows(`SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
      AND objid = (hashtext('${lockKey}')::bigint & 4294967295)::oid
      AND database = (SELECT oid FROM pg_database WHERE datname = 'concurrent')`);
  const overlapped = await waitUntil(() => waiters().length === 1, 119);
  const waiting = waiters();
  const holders = advisoryHolders(concurrent);
  await holder.release();
  const results = await Promise.all([first, second]);
  assert(overlapped, "concurrent: the second run never waited on the advisory lock the first run holds");
  assert.deepEqual(holders, [pid], "concurrent: the held first run does not hold the advisory lock");
  assert.notDeepEqual(waiting, [pid], "concurrent: the advisory lock waiter is the first run");
  for (const [index, outcome] of results.entries())
    assert.equal(outcome.status, 0, `concurrent: authfn:migrate run ${index + 1} failed:\n${outcome.output}`);
  assertSchema(concurrent);
  console.log(`concurrent: run 2 (backend ${waiting[0]}) waited on the advisory lock run 1 (backend ${pid}) held; ` +
    "both succeed and journal each migration once");
}

/**
 * A `db:push` v2 database whose migrating role owns a schema named after it,
 * which the default `search_path` (`"$user", public`) puts first: the run
 * upgrades `public`, leaves the role schema empty, keeps the rows, and a
 * second run applies nothing.
 */
async function roleSchemaCase(pg: DisposablePostgres): Promise<void> {
  const roleSchema = database(pg, "role_schema");
  const rows = pushV2WithRows(pg, roleSchema);
  roleSchema.sql("DO $$ BEGIN EXECUTE format('CREATE SCHEMA %I', current_user); END $$");
  assert.equal(roleSchema.sql("SELECT (current_schemas(false))[1] = current_user"), "t",
    "role_schema: the role schema is not first on the default search_path");
  await migrate(roleSchema);
  const shadow = roleSchema.rows(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_user`);
  assert.deepEqual(shadow, [], "role_schema: the run created AuthFn objects in the role schema instead of public");
  assertSchema(roleSchema);
  assertRowsKept(roleSchema, rows);
  await assertSecondRunAppliesNothing(roleSchema);
  console.log("role_schema: with a role-named schema first on search_path the history upgrades public and nothing else");
}

/**
 * A complete v2 store with rows in a role-named schema first on the default
 * `search_path` (where `db:push` creates tables while that schema exists),
 * built by pushing to `public` and moving every table there: the run exits
 * nonzero naming the schema, before the advisory lock and any DDL, so no
 * second AuthFn set or journal appears in `public` and the v2 store keeps its
 * objects and rows. Renamed to a schema the migration role's `search_path`
 * does not list (a store only another role's runtime reads), or moved into
 * `information_schema`, it is refused the same way.
 */
async function roleSchemaPushedCase(pg: DisposablePostgres): Promise<void> {
  const db = database(pg, "role_schema_pushed");
  const rows = pushV2WithRows(pg, db);
  db.sql(`DO $$ DECLARE t text; BEGIN
    EXECUTE format('CREATE SCHEMA %I', current_user);
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
      EXECUTE format('ALTER TABLE public.%I SET SCHEMA %I', t, current_user);
    END LOOP; END $$`);
  assert.deepEqual(v2Catalog(db, "current_user"), expectedV2Catalog, "role_schema_pushed: the role schema does not hold the whole v2 store");
  assert.deepEqual(publicTables(db), [], "role_schema_pushed: AuthFn tables are still in public");
  assert.deepEqual(sampleRows(db), rows, "role_schema_pushed: the sample rows did not move with the v2 store");
  const refused = async (schema: string) => {
    const result = await db.migrate();
    assert.notEqual(result.status, null, `role_schema_pushed: authfn:migrate ran until it was killed:\n${result.output}`);
    assert.notEqual(result.status, 0, `role_schema_pushed: authfn:migrate migrated public although AuthFn tables are in ${schema}`);
    assert(result.output.includes(`AUTHFN_MIGRATION_SCHEMA_CONFLICT: AuthFn tables exist in schema "${schema}" outside public`),
      `role_schema_pushed: authfn:migrate did not name the schema ${schema}:\n${result.output}`);
    assert.deepEqual(publicTables(db), [], "role_schema_pushed: the refused run created tables in public");
    assert.equal(db.sql("SELECT count(*) FROM pg_namespace WHERE nspname = 'drizzle'"), "0",
      "role_schema_pushed: the refused run created the journal schema");
    assert.deepEqual(v2Catalog(db, `'${schema}'`), expectedV2Catalog, `role_schema_pushed: the refused run changed the v2 store in ${schema}`);
  };
  await refused("postgres");
  assert.deepEqual(sampleRows(db), rows, "role_schema_pushed: the sample rows changed");
  db.sql("ALTER SCHEMA postgres RENAME TO account_runtime");
  await refused("account_runtime");
  db.sql(`DO $$ DECLARE t text; BEGIN
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'account_runtime' LOOP
      EXECUTE format('ALTER TABLE account_runtime.%I SET SCHEMA information_schema', t);
    END LOOP; END $$`);
  await refused("information_schema");
  console.log("role_schema_pushed: a v2 store in a role-named schema, a schema off the migration search_path or a system schema " +
    "stops the run before the lock and any DDL");
}

/**
 * The migration session proves its own target before it locks or changes
 * anything. The client is built from the parse of the database URL, so a
 * session that reaches another target is simulated by checking it against a
 * target naming another database, another user, or TLS it does not have:
 * each is refused by prepareAuthfnMigrationSession before the advisory lock,
 * with no table and no drizzle schema created; the parsed target passes and
 * takes the lock.
 */
async function sessionTargetCase(pg: DisposablePostgres): Promise<void> {
  const db = database(pg, "session_target");
  const target = parseAuthfnDatabaseUrl({ DATABASE_URL: pg.url(db.name) });
  const wrongTargets = [
    ["another database", { ...target, database: "other_database" }, /database session_target, expected other_database/],
    ["another user", { ...target, user: "other_user" }, /user postgres, expected other_user/],
    ["TLS the session does not have", { ...target, tls: "verify-full" as const }, /an unencrypted session/]
  ] as const;
  await inSequence(wrongTargets, async ([label, wrong, message]) => {
    const sql = openAuthfnMigrationClient(target, { max: 1, onnotice: () => undefined });
    try {
      await assert.rejects(prepareAuthfnMigrationSession(sql, wrong), message, `session_target: ${label} was not refused`);
      assert.deepEqual(advisoryHolders(db), [], `session_target: ${label} took the advisory lock`);
    } finally {
      await sql.end({ timeout: 5 });
    }
    assert.deepEqual(publicTables(db), [], `session_target: ${label} created tables`);
    assert.equal(db.sql("SELECT count(*) FROM pg_namespace WHERE nspname = 'drizzle'"), "0", `session_target: ${label} created the drizzle schema`);
  });
  const sql = openAuthfnMigrationClient(target, { max: 1, onnotice: () => undefined });
  try {
    await prepareAuthfnMigrationSession(sql, target);
    assert.equal(advisoryHolders(db).length, 1, "session_target: the parsed target did not take the advisory lock");
  } finally {
    await sql.end({ timeout: 5 });
  }
  console.log("session_target: another database, another user or missing TLS stop the session before the lock and any DDL; the parsed target passes");
}

const cases: Record<string, (pg: DisposablePostgres) => Promise<void>> = {
  fresh: freshCase,
  pushed_v2: pushedV2Case,
  pushed_locks: pushedLocksCase,
  statement_timeout: statementTimeoutCase,
  lock_held: lockHeldCase,
  stopped: stoppedCase,
  concurrent: concurrentCase,
  role_schema: roleSchemaCase,
  role_schema_pushed: roleSchemaPushedCase,
  session_target: sessionTargetCase
};
const selected = process.argv.slice(2);
for (const name of selected) assert(Object.hasOwn(cases, name), `Unknown case ${name}; expected one of ${Object.keys(cases).join(", ")}`);
const pg = await startDisposablePostgres();
try {
  await inSequence(
    Object.entries(cases).filter(([name]) => selected.length === 0 || selected.includes(name)),
    ([, check]) => check(pg)
  );
} finally {
  pg.stop();
}
