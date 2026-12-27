import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createAccountPurges } from "../datafn/account-purges.js";
import type { SyncServer } from "../datafn/server.js";
import { createNodeSyncDatabase } from "../db/datafn-node.js";
import { startDisposablePostgres, waitUntil, type DisposablePostgres } from "../testing/disposable-postgres.js";
import { createDiagnosticReportStore, DIAGNOSTIC_REPORT_RETENTION_MS } from "./diagnostic-report-store.js";
import type { DiagnosticReport } from "./diagnostics-routes.js";

const SETTLE_MS = 16 * 60 * 1000;
const report: DiagnosticReport = {
  report: "fake-report-text",
  product: "nucleum",
  environment: "test",
  appVersion: "0.0.0-test",
  note: "  fake \ud83d\ude00 note\n **kept as sent** ",
  accountId: "user_gone",
  receivedAt: new Date(),
  regionId: "test-region"
};

let postgres: DisposablePostgres;
let writer: ReturnType<typeof createNodeSyncDatabase>;
let purger: ReturnType<typeof createNodeSyncDatabase>;

const save = (accountExists: () => Promise<boolean>, fields: Partial<DiagnosticReport> = {}) =>
  createDiagnosticReportStore(() => writer.adapter).save({ ...report, ...fields }, accountExists);
const sql = (statement: string) => postgres.sql("postgres", statement);
const accounts = () => sql("SELECT account_id FROM diagnostic_reports ORDER BY account_id");

beforeAll(async () => {
  postgres = await startDisposablePostgres();
  const migrationsFolder = fileURLToPath(new URL("../../drizzle/datafn", import.meta.url));
  sql(readMigrationFiles({ migrationsFolder }).flatMap((migration) => migration.sql).join("\n"));
  sql("ALTER DATABASE postgres SET default_transaction_isolation = 'repeatable read'");
  writer = createNodeSyncDatabase(postgres.url("postgres"));
  purger = createNodeSyncDatabase(postgres.url("postgres"));
}, 60_000);

afterAll(async () => {
  await Promise.allSettled([writer?.close(), purger?.close()]);
  postgres?.stop();
});

beforeEach(() => {
  sql("TRUNCATE diagnostic_reports");
});

it("keeps the text as sent and removes only expired reports", async () => {
  await save(async () => true);
  await save(async () => true, {
    accountId: null,
    receivedAt: new Date(Date.now() - DIAGNOSTIC_REPORT_RETENTION_MS - 1000)
  });

  expect(await createDiagnosticReportStore(() => writer.adapter).deleteExpired()).toBe(1);
  const rows = await writer.adapter.findMany({ model: "diagnosticReports", where: [] });
  expect(rows).toEqual([{ ...report, id: expect.any(String), receivedAt: report.receivedAt.getTime() }]);
});

it("makes the account purge wait for a report still being saved and removes it", async () => {
  await save(async () => true, { accountId: "user_other" });
  let now = Date.now();
  const purges = createAccountPurges({
    database: async () => purger.adapter,
    regionId: "test-region",
    getSyncServer: async () => ({
      eraseNamespace: async () => ({ total: 0, pendingPlanParts: 0, pendingDirectoryTasks: 0 })
    }) as unknown as SyncServer,
    getFiles: async () => null,
    accountExists: async () => false,
    now: () => now
  });
  await purges.enqueue("user_gone");
  expect((await purges.runDue()).waiting).toBe(1);
  now += SETTLE_MS;

  let purge: ReturnType<typeof purges.runDue> | undefined;
  let waited = false;
  await save(async () => {
    purge = purges.runDue();
    waited = await waitUntil(() => sql(
      "SELECT count(*) FROM pg_locks WHERE NOT granted AND relation = 'diagnostic_reports'::regclass"
    ) === "1", 12);
    return true;
  });

  expect(waited).toBe(true);
  expect((await purge)?.purged).toBe(1);
  expect(accounts()).toBe("user_other");
}, 30_000);

it.each([
  ["its account is gone", async () => false],
  ["the connection is lost before the account is checked", async () => {
    sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE state = 'idle in transaction'");
    return true;
  }]
])("keeps nothing of a linked report when %s", async (_name, accountExists) => {
  await expect(save(accountExists)).rejects.toThrow();
  expect(accounts()).toBe("");
}, 30_000);
