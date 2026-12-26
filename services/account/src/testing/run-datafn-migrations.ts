import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { getTableConfig } from "drizzle-orm/pg-core";
import { createNodeSyncDatabase } from "../db/datafn-node.js";
import { schema } from "../db/sync-schema.js";
import { insertDatafnTestTag, listDatafnTestTags, startDatafnStorageServer } from "./datafn-storage.js";
import { run, startDisposablePostgres } from "./disposable-postgres.js";

const migrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(
    new URL("../../drizzle/datafn", import.meta.url)
  )
});
const initialData = `
INSERT INTO "publicLink" (__ns, id, created_at, updated_at, level, principal_id, resource, scope, token_hash)
VALUES ('fixture', 'link', 0, 0, 'viewer', 'principal', 'node', 'resource', 'fixture-hash');
`;
const verification = `
UPDATE "publicLink" SET resource_region = 'insouth' WHERE id = 'link';
INSERT INTO capture (__ns, id, created_at, updated_at) VALUES ('fixture', 'capture', 0, 0);
INSERT INTO session (__ns, id, blocks, created_at, updated_at, elapsed, end_unix, extended, start_unix, type)
VALUES ('fixture', 'session', '[]', 0, 0, 10, 10, 0, 0, 'COUNTUP');
INSERT INTO "sessionLog" (__ns, id, created_at, updated_at, end_unix, start_unix, session_id)
VALUES ('fixture', 'log', 0, 0, 10, 0, 'session');
INSERT INTO session_items (__ns, id, item_id, session_id, to_resource)
VALUES ('fixture', 'item', 'node', 'session', 'node');
DELETE FROM session WHERE __ns = 'fixture' AND id = 'session';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "publicLink" WHERE id = 'link' AND resource_region = 'insouth' AND token_hash = 'fixture-hash') THEN
    RAISE EXCEPTION 'Public link data was not preserved';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM capture WHERE id = 'capture' AND method = 'MARKDOWN' AND refresh_id = 0 AND children_with_structure = '[]'::jsonb AND root_structure = '[]'::jsonb) THEN
    RAISE EXCEPTION 'Capture defaults do not match the mapping';
  END IF;
  IF EXISTS (SELECT 1 FROM "sessionLog") OR EXISTS (SELECT 1 FROM session_items) THEN
    RAISE EXCEPTION 'Session relations were not deleted by cascade';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'publicLink_resource_region_idx') THEN
    RAISE EXCEPTION 'Public link region index is missing';
  END IF;
END $$;
`;

const ancestorInactiveTables = [
  { table: "node", columns: ", content_type", values: ", 'fixture'" },
  { table: "objective", columns: ", status, type", values: ", 'fixture', 'fixture'" },
  { table: "task", columns: ", date_unix", values: ", 0" }
];

/** Builds the insert of one fixture row per given id and `is_ancestor_inactive` value. */
function insertAncestorInactive({ table, columns, values }: (typeof ancestorInactiveTables)[number], rows: Record<string, "NULL" | "true">): string {
  const tuples = Object.entries(rows).map(([id, value]) => `('fixture', '${id}', 0, 0, ${value}${values})`);
  return `INSERT INTO "${table}" (__ns, id, created_at, updated_at, is_ancestor_inactive${columns}) VALUES ${tuples.join(", ")};`;
}

const namespace = "user:test-storage-migration";
const legacyTag = "linkTag:test-migration-legacy";
const newTag = "linkTag:test-migration-new";
const legacyStorage = `
INSERT INTO "linkTag" (__ns, id, label, created_at, updated_at)
VALUES ('${namespace}', '${legacyTag}', 'A legacy tag', 0, 0);
INSERT INTO __datafn_changes (id, namespace, server_seq, resource, record_id, op, record, created_at)
VALUES ('test-legacy-change', '${namespace}', 1, 'linkTag', '${legacyTag}', 'upsert',
        '{"id":"${legacyTag}","label":"A legacy tag"}', '1970-01-01T00:00:00Z');
INSERT INTO __datafn_meta (id, namespace, next_server_seq)
VALUES ('meta:${namespace}', '${namespace}', 2);
INSERT INTO __datafn_permissions_global
  (id, __ns, resource_type, resource_ns, resource_id, principal_id, level, grant_kind, granted_by, granted_at)
VALUES ('test-legacy-grant', '${namespace}', 'linkTag', '${namespace}', '${legacyTag}',
        'user:test-migration-recipient', 'viewer', 'record', '${namespace}', 0);
`;

const postgres = await startDisposablePostgres();
try {
  for (const mode of ["fresh", "upgrade"]) {
    const database = `tidy_757_${mode}`;
    run(postgres.docker, ["exec", postgres.container, "createdb", "-U", "postgres", database]);
    const sql = (input: string) => postgres.sql(database, input);
    const apply = (migration: (typeof migrations)[number]) => sql(migration.sql.join(";\n"));

    if (mode === "upgrade") {
      apply(migrations[0]);
      sql(initialData);
      for (const table of ancestorInactiveTables) {
        sql(insertAncestorInactive(table, { "ancestor-missing": "NULL", "ancestor-true": "true" }));
      }
      for (const migration of migrations.slice(1, 6)) apply(migration);
      sql(legacyStorage);
      for (const migration of migrations.slice(6)) apply(migration);
      assert.equal(sql("SELECT count(*) FROM __datafn_changes WHERE id = 'test-legacy-change' AND rev IS NULL AND rev_certified IS NULL;"), "1");
      assert.equal(sql("SELECT count(*) FROM __datafn_permissions_global WHERE id = 'test-legacy-grant' AND grant_identity IS NULL AND grant_incarnation IS NULL;"), "1");
      for (const { table } of ancestorInactiveTables) {
        assert.equal(
          sql(`SELECT id, is_ancestor_inactive FROM "${table}" WHERE __ns = 'fixture' ORDER BY id;`),
          "ancestor-missing|f\nancestor-true|t",
          `Existing ${table} rows have the wrong is_ancestor_inactive`
        );
      }
    } else {
      for (const migration of migrations) apply(migration);
      sql(initialData);
    }

    const actual = new Set(
      sql(
        "SELECT table_name || '.' || column_name FROM information_schema.columns WHERE table_schema = 'public';"
      ).split("\n")
    );
    let columns = 0;
    for (const table of Object.values(schema)) {
      const config = getTableConfig(table);
      for (const column of config.columns) {
        assert(
          actual.has(`${config.name}.${column.name}`),
          `Missing mapped column ${config.name}.${column.name}`
        );
        columns++;
      }
    }
    sql(verification);
    for (const table of ancestorInactiveTables) {
      assert.throws(
        () => sql(insertAncestorInactive(table, { "ancestor-refused": "NULL" })),
        /null value in column "is_ancestor_inactive" .* violates not-null constraint/,
        `A new ${table.table} row was not refused for its missing is_ancestor_inactive`
      );
    }

    const storage = createNodeSyncDatabase(postgres.url(database));
    try {
      const server = await startDatafnStorageServer(storage.adapter);
      try {
        const priorTags = mode === "upgrade" ? [legacyTag] : [];
        assert.deepEqual(await listDatafnTestTags(server.executor, namespace), priorTags);
        assert.equal((await insertDatafnTestTag(server.executor, namespace, newTag, "Z new tag")).ok, true);
        assert.deepEqual(await listDatafnTestTags(server.executor, namespace), [...priorTags, newTag]);
        assert.equal(sql(`SELECT count(*) FROM __datafn_changes WHERE record_id = '${newTag}';`), "1");
      } finally {
        await server.close();
      }
    } finally {
      await storage.close();
    }
    console.log(
      `${mode}: ${migrations.length} migrations, ${columns} mapped columns, public links, capture defaults, session cascades, inactive ancestors, and DataFn reads/writes passed`
    );
  }
} finally {
  postgres.stop();
}
