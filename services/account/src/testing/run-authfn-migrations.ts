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
  assertAuthfnSessionTarget,
  assertAuthfnTablesOnlyInPublic,
  openAuthfnMigrationClient,
  parseAuthfnDatabaseUrl,
  prepareAuthfnMigrationSession
} from "../db/authfn-migration-client";
import { createAccountAuthPlugins } from "../auth/plugins";
import * as authfnTables from "../db/generated/authfn-schema";
import * as authfnV2Tables from "./fixtures/authfn-schema-v2";
import { onInterrupt, run, startDisposablePostgres, waitUntil, type DisposablePostgres } from "./disposable-postgres";

/**
 * Verifies the AuthFn schema and migration history against AuthFn 0.10.0
 * `getSchema()` for the account plugin set (schema v3):
 *
 * - the checked-in Drizzle schema is what `authfn:generate` produces today,
 *   and it maps every getSchema() table, column, index, unique constraint and
 *   foreign key, and nothing else, with the `nucleus_account` prefix;
 * - the history only adds: every statement is one of the additive forms
 *   the shipped files use (an allow-list), so none drops, truncates, deletes,
 *   updates, renames or alters a column;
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
 * - on a database whose journal ends at 0001, with rows, the run adds the
 *   OAuth provider tables, ends with that same schema and keeps the rows;
 * - on a `db:push` v2 database, a run held after its last statement locks
 *   only the two tables v3 changes, so sign-in session writes go on, and a
 *   statement that outlasts `statement_timeout` fails the run, which changes
 *   nothing, and the next run completes;
 * - on a `db:push` v2 database whose role owns a schema first on the default
 *   `search_path`, the run upgrades `public` and leaves that schema empty;
 *   when the v2 store is in that schema, or in any schema but `public`, the
 *   run is refused naming it, before the advisory lock and any DDL, even
 *   when the role's `search_path` puts shadow `pg_class` and `pg_stat_ssl`
 *   views and `=` operators ahead of `pg_catalog`, and a refused run adds no
 *   v3 column to the store;
 * - a migration session that is not connected to the parsed database as the
 *   parsed user (or is unencrypted where TLS is expected) stops before the
 *   advisory lock and before any DDL.
 *
 * Pass case names (`fresh`, `pushed_v2`, `before_oauth_provider`,
 * `pushed_locks`, `statement_timeout`, `lock_held`, `stopped`, `concurrent`,
 * `role_schema`, `role_schema_pushed`, `role_search_path_shadow`,
 * `session_target`) to run only those cases. On SIGINT or SIGTERM the runner kills its
 * `authfn:migrate` and psql children and removes the container before it exits.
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

assert.equal(authfnSchema.version, 4, "The AuthFn schema source is not AuthFn schema v4");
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
 * The SQL token classes, tried in order at each position: whitespace, a
 * lower-case quoted identifier, a single-quoted string, a word, a number, or
 * `$$`, `::` or one punctuation mark. Anything else (a comment, a backslash, a
 * carriage return, a non-ASCII character, a `$tag$` quote) is no token, so a
 * statement holding it is refused.
 */
const SQL_TOKENS = [/[ \t\n]+/y, /"[a-z0-9_]+"/y, /'[^']*'/y, /[A-Za-z_]\w*/y, /\d+/y, /\$\$|::|[(),;.=]/y];

/** The token of the first class that matches `statement` at `position`, or undefined. */
function tokenAt(statement: string, position: number): string | undefined {
  for (const pattern of SQL_TOKENS) {
    pattern.lastIndex = position;
    const token = pattern.exec(statement)?.[0];
    if (token !== undefined) return token;
  }
  return undefined;
}

/** `statement` as its tokens joined by one space, or null when a character belongs to no token. */
function canonicalSql(statement: string): string | null {
  const tokens: string[] = [];
  let position = 0;
  while (position < statement.length) {
    const token = tokenAt(statement, position);
    if (token === undefined) return null;
    if (token.trim() !== "") tokens.push(token);
    position += token.length;
  }
  return tokens.join(" ");
}

const ID = /"[a-z0-9_]+"/.source;
const TYPE = /(?:text|integer|boolean|json|timestamp with time zone)/.source;
const BTREE = String.raw`ON ${ID} USING btree \( ${ID}(?: , ${ID})* \)`;
const GUARDED = (guard: string, body: string) =>
  new RegExp(String.raw`^DO \$\$ BEGIN IF ${guard} THEN ${body} ; END IF ; END \$\$(?: ;)?$`);
const COLUMN = new RegExp(`^${ID} ${TYPE}(?: PRIMARY KEY)?(?: NOT NULL)?$`);
const UNIQUE_CONSTRAINT = new RegExp(String.raw`^CONSTRAINT ${ID} UNIQUE \( ${ID} \)$`);
const CREATE_TABLE = new RegExp(String.raw`^CREATE TABLE IF NOT EXISTS ${ID} \( (.+) \)(?: ;)?$`);

/**
 * The additive statement forms the history may use, as canonical SQL: a
 * guarded `DO $$` block may hold only the one catalog check and the one
 * statement the shipped files use, with the guard naming the object it creates.
 */
const ADDITIVE_FORMS: [string, RegExp][] = [
  ["index", new RegExp(`^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS ${ID} ${BTREE}(?: ;)?$`)],
  ["add column", new RegExp(`^ALTER TABLE ${ID} ADD COLUMN IF NOT EXISTS ${ID} ${TYPE}(?: ;)?$`)],
  ["guarded index", GUARDED(String.raw`to_regclass \( 'public\.(${ID})' \) IS NULL`,
    String.raw`CREATE (?:UNIQUE )?INDEX IF NOT EXISTS \1 ${BTREE}`)],
  ["guarded foreign key", GUARDED(
    String.raw`NOT EXISTS \( SELECT 1 FROM pg_constraint WHERE conrelid = 'public\.(${ID})' :: regclass AND conname = '([a-z0-9_]+)' \)`,
    String.raw`ALTER TABLE \1 ADD CONSTRAINT "\2" FOREIGN KEY \( ${ID} \) REFERENCES "public" \. ${ID} \( ${ID} \) ON DELETE no action ON UPDATE no action`)]
];

/**
 * The additive form of one history statement (an allow-list): `CREATE TABLE
 * IF NOT EXISTS` with plain columns and UNIQUE constraints, `CREATE [UNIQUE]
 * INDEX IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` without a
 * default, or a `DO $$` block that creates one index or foreign key when the
 * catalog lacks it. Returns null for anything else, such as a DROP, TRUNCATE,
 * DELETE, UPDATE, RENAME, ALTER of a column, EXECUTE, any other `DO` body, a
 * comment, or two statements.
 */
function additiveForm(statement: string): string | null {
  const canonical = canonicalSql(statement);
  if (canonical === null) return null;
  const table = CREATE_TABLE.exec(canonical);
  if (table) return table[1].split(" , ").every((part) => COLUMN.test(part) || UNIQUE_CONSTRAINT.test(part)) ? "create table" : null;
  return ADDITIVE_FORMS.find(([, form]) => form.test(canonical))?.[0] ?? null;
}

/**
 * The first statement of a migration file, split on `--> statement-breakpoint`
 * as drizzle runs it, that is not an additive form, or null. Only whole `--`
 * lines at the start of the file (its header) are set aside first.
 */
function refusedStatement(file: string): string | null {
  const statements = file.split("--> statement-breakpoint");
  const refused = statements.find(
    (statement, index) => additiveForm(index === 0 ? statement.replace(/^(?:--[^\n\r]*\n)*/, "") : statement) === null
  );
  return refused === undefined ? null : refused.trim();
}

const guardedIndex = (guard: string, body: string) =>
  `DO $$ BEGIN\n IF to_regclass('public."${guard}"') IS NULL THEN\n  ${body};\n END IF;\nEND $$;`;
const guardedForeignKey = (tail: string) =>
  `DO $$ BEGIN\n IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."t"'::regclass AND conname = 't_u_fk') THEN\n` +
  `  ALTER TABLE "t" ADD CONSTRAINT "t_u_fk" FOREIGN KEY ("u") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;${tail}\n` +
  " END IF;\nEND $$;";
for (const [statement, form] of [
  ['CREATE TABLE IF NOT EXISTS "t" (\n\t"id" text PRIMARY KEY NOT NULL,\n\t"c" json,\n\tCONSTRAINT "t_c_unique" UNIQUE("c")\n);\n', "create table"],
  ['CREATE UNIQUE INDEX IF NOT EXISTS "i" ON "t" USING btree ("a","b");', "index"],
  ['\nALTER TABLE "t" ADD COLUMN IF NOT EXISTS "c" timestamp with time zone;', "add column"],
  [guardedIndex("i", 'CREATE INDEX IF NOT EXISTS "i" ON "t" USING btree ("a")'), "guarded index"],
  [guardedForeignKey(""), "guarded foreign key"],
  ["DO 'BEGIN ALTER TABLE t ALTER -- x\nCOLUMN c TYPE text; END'", null],
  ["ALTER TABLE t ALTER c TYPE text USING c::text", null],
  ["ALTER TABLE t ALTER c SET DATA TYPE int", null],
  ['ALTER TABLE "t" ALTER COLUMN "c" TYPE text', null],
  ['DROP TABLE "t"', null],
  ['DROP INDEX IF EXISTS "i"', null],
  ['TRUNCATE "t"', null],
  ['DELETE FROM "t"', null],
  ['UPDATE "t" SET "c" = 1', null],
  ['ALTER TABLE "t" RENAME COLUMN "a" TO "b"', null],
  ['ALTER TABLE "t" RENAME TO "u"', null],
  ["DO $$ BEGIN EXECUTE 'DROP TABLE t'; END $$;", null],
  ["DO $$ BEGIN PERFORM 1; END $$;", null],
  [guardedIndex("i", 'CREATE INDEX IF NOT EXISTS "j" ON "t" USING btree ("a")'), null],
  [guardedIndex("i", 'CREATE INDEX IF NOT EXISTS "i" ON "t" USING btree ("a"); DROP TABLE "t"'), null],
  [guardedForeignKey(' DELETE FROM "t";'), null],
  ['ALTER TABLE "t" ADD COLUMN IF NOT EXISTS "c" text; DROP TABLE "t";', null],
  ['ALTER TABLE "t" ADD COLUMN IF NOT EXISTS "c" integer DEFAULT 0;', null],
  ['CREATE INDEX IF NOT EXISTS "i" ON "t" USING btree ("a"); -- note', null],
  ['CREATE/**/INDEX IF NOT EXISTS "i" ON "t" USING btree ("a")', null],
  ['ALTER TABLE "t" ADD COLUMN IF NOT EXISTS "c" text;\r', null],
  ['CREATE TABLE "t" ("id" text)', null],
  ['CREATE TABLE IF NOT EXISTS "t" ("id" text, "c" text REFERENCES "u"("id") ON DELETE cascade)', null],
  ["", null]
] as const)
  assert.equal(additiveForm(statement), form, `the additive-only check misreads: ${statement}`);
for (const [file, refused] of [
  ['-- header\n-- more\nALTER TABLE "t" ADD COLUMN IF NOT EXISTS "c" text;--> statement-breakpoint\nDROP TABLE "t";', 'DROP TABLE "t";'],
  ['-- header\rDROP TABLE "t";', '-- header\rDROP TABLE "t";'],
  ['ALTER TABLE "t" ADD COLUMN IF NOT EXISTS "c" text;--> statement-breakpoint\n-- note\nDROP TABLE "t";', '-- note\nDROP TABLE "t";'],
  ['-- header\nCREATE INDEX IF NOT EXISTS "i" ON "t" USING btree ("a");', null]
] as const)
  assert.equal(refusedStatement(file), refused, `the additive-only check misreads the file: ${file}`);

/** The history only adds: every statement of every migration file is an additive form. */
assert.equal(
  readdirSync(migrationsFolder).filter((file) => file.endsWith(".sql")).length,
  migrations.length,
  "drizzle/authfn holds a SQL file the journal does not list"
);
for (const file of readdirSync(migrationsFolder).filter((name) => name.endsWith(".sql"))) {
  const refused = refusedStatement(readFileSync(path.join(migrationsFolder, file), "utf8"));
  assert.equal(refused, null, `${file} has a statement that is not an allowed additive form: ${refused}`);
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
        const kill = () => {
          if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        };
        const unregister = onInterrupt(kill);
        const deadline = setTimeout(() => {
          output += `\nauthfn:migrate was still running after ${migrateDeadlineMs} ms and was killed`;
          kill();
        }, migrateDeadlineMs);
        child.stdout.on("data", (chunk) => (output += chunk));
        child.stderr.on("data", (chunk) => (output += chunk));
        child.on("error", (error) => {
          clearTimeout(deadline);
          unregister();
          reject(error);
        });
        child.on("close", (status) => {
          clearTimeout(deadline);
          unregister();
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
 * The v3 columns (`failed_attempt_count`, `locked_until`) of the two-factor
 * enrollments table in any schema, as `schema.column` rows; a refused run
 * must leave none on a v2 store.
 */
const v3Columns = (db: Database) =>
  db.rows(`SELECT table_schema || '.' || column_name FROM information_schema.columns
    WHERE table_name = 'nucleus_account_two_factor_enrollments' AND column_name IN ('failed_attempt_count', 'locked_until')`);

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
  const unregister = onInterrupt(() => holder.kill("SIGKILL"));
  holder.on("close", unregister);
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
 * A database whose journal ends at 0001, with rows: the state every deployed
 * database is in before the OAuth provider tables. The run adds the later
 * migrations, ends with the same schema as a fresh database and keeps the rows.
 */
async function beforeOAuthProviderCase(pg: DisposablePostgres): Promise<void> {
  const deployed = database(pg, "before_oauth_provider");
  const rows = pushV2WithRows(pg, deployed);
  const applied = migrations.slice(0, 2);
  deployed.sql(`${applied.flatMap((migration) => migration.sql).join("\n")}
    CREATE SCHEMA drizzle;
    CREATE TABLE ${journal} (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint);
    INSERT INTO ${journal} (hash, created_at) VALUES ${applied.map((migration) => `('${migration.hash}', ${migration.folderMillis})`).join(", ")};`);
  const providerTables = () => publicTables(deployed).filter((name) => name.startsWith("nucleus_account_oauth_provider_"));
  assert.deepEqual(providerTables(), [], "before_oauth_provider: the provider tables exist before their migration");
  await migrate(deployed);
  assertSchema(deployed);
  assertRowsKept(deployed, rows);
  await assertSecondRunAppliesNothing(deployed);
  console.log(`before_oauth_provider: the run adds ${providerTables().length} provider tables after 0001 and keeps the ${rows.length} sample rows`);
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
    assert.deepEqual(v3Columns(db), [], `role_schema_pushed: the refused run added v3 columns to the v2 store in ${schema}`);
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
 * A v2 store with rows in schema `account_runtime`, while the migration role's
 * `search_path` in this database is `shadow, pg_catalog, account_runtime,
 * public` and `shadow`
 * holds a `pg_class` view that lists nothing, a `pg_stat_ssl` view that
 * reports every session encrypted, and `=` operators on `oid`, `integer` and
 * `text` that are never true. With that path unpinned, the session target
 * check still sees the loopback session is unencrypted, the namespace check
 * still finds the store,
 * and `authfn:migrate` exits nonzero naming `account_runtime` with no table,
 * journal or change to the store (read back with `account_runtime` on the
 * role's `search_path` in place of the shadow views).
 */
async function roleSearchPathShadowCase(pg: DisposablePostgres): Promise<void> {
  const db = database(pg, "role_search_path_shadow");
  const rows = pushV2WithRows(pg, db);
  db.sql(`CREATE SCHEMA account_runtime; CREATE SCHEMA shadow;
    CREATE VIEW shadow.pg_class AS SELECT * FROM pg_catalog.pg_class WHERE false;
    CREATE VIEW shadow.pg_stat_ssl AS SELECT pg_catalog.pg_backend_pid() AS pid, true AS ssl;
    DO $$ DECLARE t text; BEGIN
      FOREACH t IN ARRAY ARRAY['oid', 'integer', 'text'] LOOP
        EXECUTE format('CREATE FUNCTION shadow.never_equal(%1$s, %1$s) RETURNS boolean LANGUAGE sql IMMUTABLE AS %2$L', t, 'SELECT false');
        EXECUTE format('CREATE OPERATOR shadow.= (LEFTARG = %1$s, RIGHTARG = %1$s, FUNCTION = shadow.never_equal)', t);
      END LOOP; END $$;
    DO $$ DECLARE t text; BEGIN
      FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
        EXECUTE format('ALTER TABLE public.%I SET SCHEMA account_runtime', t);
      END LOOP; END $$;
    ALTER ROLE postgres IN DATABASE role_search_path_shadow SET search_path = shadow, pg_catalog, account_runtime, public`);
  const target = parseAuthfnDatabaseUrl({ DATABASE_URL: pg.url(db.name) });
  let result: { status: number | null; output: string };
  try {
    assert.equal(db.sql(`SELECT (SELECT count(*) FROM pg_class) || '|' || (SELECT ssl FROM pg_stat_ssl LIMIT 1)
        || '|' || (1::oid = 1::oid) || '|' || (1 = 1) || '|' || ('a'::text = 'a'::text)`),
      "0|true|false|false|false", "role_search_path_shadow: the role's search_path does not resolve to the shadow views and operators");
    const sql = openAuthfnMigrationClient(target, { max: 1, onnotice: () => undefined });
    try {
      await assert.rejects(assertAuthfnSessionTarget(sql, { ...target, tls: "verify-full" }), /an unencrypted session/,
        "role_search_path_shadow: the session target check read the shadow pg_stat_ssl");
      await assert.rejects(assertAuthfnTablesOnlyInPublic(sql), /AUTHFN_MIGRATION_SCHEMA_CONFLICT: AuthFn tables exist in schema "account_runtime"/,
        "role_search_path_shadow: the namespace check read the shadow pg_class");
    } finally {
      await sql.end({ timeout: 5 });
    }
    result = await db.migrate();
  } finally {
    db.sql("ALTER ROLE postgres IN DATABASE role_search_path_shadow SET search_path = account_runtime, public");
  }
  assert.notEqual(result.status, null, `role_search_path_shadow: authfn:migrate ran until it was killed:\n${result.output}`);
  assert.notEqual(result.status, 0, "role_search_path_shadow: authfn:migrate migrated public although AuthFn tables are in account_runtime");
  assert(result.output.includes('AUTHFN_MIGRATION_SCHEMA_CONFLICT: AuthFn tables exist in schema "account_runtime" outside public'),
    `role_search_path_shadow: authfn:migrate did not name the schema account_runtime:\n${result.output}`);
  assert.deepEqual(publicTables(db), [], "role_search_path_shadow: the refused run created tables in public");
  assert.equal(db.sql("SELECT count(*) FROM pg_namespace WHERE nspname = 'drizzle'"), "0",
    "role_search_path_shadow: the refused run created the journal schema");
  assert.deepEqual(v2Catalog(db, "'account_runtime'"), expectedV2Catalog, "role_search_path_shadow: the refused run changed the v2 store");
  assert.deepEqual(v3Columns(db), [], "role_search_path_shadow: the refused run added v3 columns to the v2 store");
  assert.deepEqual(sampleRows(db), rows, "role_search_path_shadow: the sample rows changed");
  console.log("role_search_path_shadow: shadow pg_class and pg_stat_ssl views and = operators ahead of pg_catalog fool neither preflight check, " +
    "and the run stops before the lock and any DDL");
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
  before_oauth_provider: beforeOAuthProviderCase,
  pushed_locks: pushedLocksCase,
  statement_timeout: statementTimeoutCase,
  lock_held: lockHeldCase,
  stopped: stoppedCase,
  concurrent: concurrentCase,
  role_schema: roleSchemaCase,
  role_schema_pushed: roleSchemaPushedCase,
  role_search_path_shadow: roleSearchPathShadowCase,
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
