import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { onInterrupt } from "./disposable-postgres";

const journalPath = "meta/_journal.json";
type MigrationJournal = { entries: { tag: string }[] };

/** Reads the checked-in BillFn journal so each test can locate and check its cutoff. */
export function readBillfnMigrationJournal(historyDir: string): MigrationJournal {
  return JSON.parse(readFileSync(path.join(historyDir, journalPath), "utf8")) as MigrationJournal;
}

/** Applies the first `count` BillFn migrations and records them in the real Drizzle journal. */
export async function migrateBillfnHistoryPrefix(
  databaseUrl: string,
  historyDir: string,
  journal: MigrationJournal,
  count: number
): Promise<void> {
  const entries = journal.entries.slice(0, count);
  const prefix = mkdtempSync(path.join(tmpdir(), "billfn-history-"));
  const removePrefix = () => rmSync(prefix, { recursive: true, force: true });
  const unregister = onInterrupt(removePrefix);
  try {
    mkdirSync(path.join(prefix, "meta"));
    for (const { tag } of entries) {
      const migration = `${tag}.sql`;
      copyFileSync(path.join(historyDir, migration), path.join(prefix, migration));
    }
    writeFileSync(path.join(prefix, journalPath), JSON.stringify({ ...journal, entries }));

    const client = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
    try {
      await migrate(drizzle(client), { migrationsFolder: prefix, migrationsTable: "__drizzle_migrations_billfn" });
    } finally {
      await client.end({ timeout: 5 });
    }
  } finally {
    unregister();
    removePrefix();
  }
}
