import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import { Hono } from "hono";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerCoreRoutes } from "../app.js";
import { createAccountPurges } from "../datafn/account-purges.js";
import type { SyncServer } from "../datafn/server.js";
import { createAccountTestHarness, type AccountTestHarness } from "../testing/harness.js";
import { ACCOUNT_TEST_ORIGIN, postJson, signUpAccount } from "../testing/interface-requests.js";
import {
  createDiagnosticReportStore,
  DIAGNOSTIC_REPORTS_MODEL
} from "./diagnostic-report-store.js";
import { DIAGNOSTICS_PATH, type DiagnosticReport } from "./diagnostics-routes.js";

const runtime = vi.hoisted(() => ({
  syncDatabase: undefined as unknown,
  serve: vi.fn(() => ({ close: () => undefined })),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

vi.mock("../runtime-stores.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../runtime-stores.js")>();
  return { ...actual, createAccountCloudflareRuntimeStores: actual.createAccountNodeRuntimeStores };
});
vi.mock("../db/sync-cloudflare.js", () => ({
  createCloudflareSyncDatabase: () => ({ adapter: runtime.syncDatabase, close: async () => undefined })
}));
vi.mock("../db/datafn-node.js", () => ({
  createNodeSyncDatabase: () => ({ adapter: runtime.syncDatabase, close: async () => undefined })
}));
vi.mock("../db/node.js", () => ({
  createNodeDatabase: () => ({ adapter: memoryAdapter({ debug: false }), close: async () => undefined })
}));
vi.mock("@hono/node-server", () => ({ serve: runtime.serve }));
vi.mock("../files/processing-container.js", () => ({ FileProcessingContainer: class {} }));
vi.mock("../logging.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../logging.js")>()),
  createLogger: () => runtime.logger
}));

const now = new Date("2026-05-06T07:08:09.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const SETTLE_MS = 16 * 60 * 1000;
const NOTE = "  fake-note-text\n **kept as sent** ";
const submission = {
  report: "Diagnostic information\nfake-report-text",
  product: "nucleum",
  environment: "test",
  appVersion: "0.0.0-test"
};

type Database = ReturnType<typeof memoryAdapter>;

/** A failed statement as Drizzle reports it, with the values it was given in its message. */
const queryError = () =>
  new Error(`Failed query: test statement\nparams: ${submission.report},${NOTE}`);

const readReports = (database: Pick<Database, "findMany">) =>
  database.findMany<Record<string, unknown>>({ model: DIAGNOSTIC_REPORTS_MODEL, where: [] });

const saveReport = (database: Database, fields: Partial<DiagnosticReport> = {}) =>
  createDiagnosticReportStore(() => database).save({
    ...submission,
    note: NOTE,
    accountId: null,
    receivedAt: now,
    regionId: "test-region",
    ...fields
  }, async () => true);

function expectNoReportText(output: unknown) {
  const text = JSON.stringify(output, (_key, value) =>
    value instanceof Error ? { message: value.message, stack: value.stack, cause: value.cause } : value
  );
  expect(text).not.toContain("fake-report-text");
  expect(text).not.toContain("fake-note-text");
}

/** Starts the Node service without leaving its stop signal listeners on the test process. */
async function importNodeService() {
  const once = vi.spyOn(process, "once");
  try {
    await import("../node.js");
  } finally {
    for (const [event, listener] of once.mock.calls) {
      if (event === "SIGINT" || event === "SIGTERM") process.removeListener(event, listener);
    }
    once.mockRestore();
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("storing an accepted diagnostic report", () => {
  let harness: AccountTestHarness;
  let app: Hono;

  const send = (body: unknown, headers: Record<string, string> = {}) =>
    postJson((request) => app.fetch(request), DIAGNOSTICS_PATH, headers, body);

  beforeEach(() => {
    harness = createAccountTestHarness({ authority: ACCOUNT_TEST_ORIGIN, regionId: "test-region" });
    app = new Hono();
    registerCoreRoutes(app, {
      ...harness.services,
      infra: {
        ...harness.services.infra,
        diagnosticReports: createDiagnosticReportStore(() => harness.datafnDatabase)
      }
    });
  });

  afterEach(() => harness.reset());

  it("stores one row with every field, the note as sent and the session's account", async () => {
    const headers = await signUpAccount((request) => app.fetch(request), "fake-reporter@example.test");
    const session = await harness.services.auth.provider.authenticate(
      new Request(ACCOUNT_TEST_ORIGIN, { headers })
    );
    expect(session?.actorId).toBeTruthy();

    expect((await send({ ...submission, note: NOTE }, headers)).status).toBe(201);
    expect(await readReports(harness.datafnDatabase)).toEqual([{
      ...submission,
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      receivedAt: now.getTime(),
      regionId: "test-region",
      note: NOTE,
      accountId: session!.actorId
    }]);
    expectNoReportText(harness.logEvents());
  });

  it("stores no note and no account for a report without either", async () => {
    expect((await send(submission)).status).toBe(201);
    expect(await readReports(harness.datafnDatabase)).toEqual([
      expect.objectContaining({ ...submission, note: null, accountId: null })
    ]);
  });

  it("logs a failed save without the report or the note its error quotes", async () => {
    vi.spyOn(harness.datafnDatabase, "create").mockRejectedValueOnce(queryError());

    expect((await send({ ...submission, note: NOTE })).status).toBe(500);
    expect(await readReports(harness.datafnDatabase)).toEqual([]);
    expect(JSON.stringify(harness.logEvents())).toContain("store_failed");
    expectNoReportText(harness.logEvents());
  });

  it("keeps nothing of a report still being saved when its account is deleted and purged", async () => {
    const { runAccountPurges } = harness.services;
    const headers = await signUpAccount((request) => app.fetch(request), "fake-leaver@example.test");
    const { transaction } = harness.datafnDatabase;
    const outcomes: unknown[] = [];
    vi.spyOn(harness.datafnDatabase, "transaction").mockImplementationOnce(async (write) => {
      outcomes.push((await app.request(`${ACCOUNT_TEST_ORIGIN}/auth/account`, { method: "DELETE", headers })).status);
      outcomes.push(await runAccountPurges());
      vi.setSystemTime(Date.now() + SETTLE_MS);
      outcomes.push(await runAccountPurges());
      return transaction(write);
    });

    expect((await send({ ...submission, note: NOTE }, headers)).status).toBe(500);
    expect(outcomes).toEqual([
      200,
      expect.objectContaining({ waiting: 1 }),
      expect.objectContaining({ purged: 1 })
    ]);
    expect(await readReports(harness.datafnDatabase)).toEqual([]);
    expectNoReportText(harness.logEvents());
  });

  it.each([
    ["is gone", async () => false],
    ["cannot be checked", async () => { throw new Error("account database unavailable"); }]
  ])("keeps no linked report when its account %s, also while the database refuses deletes", async (_name, accountExists) => {
    vi.spyOn(harness.datafnDatabase, "deleteMany").mockRejectedValue(new Error("sync database unavailable"));
    const store = createDiagnosticReportStore(() => harness.datafnDatabase);
    const report = { ...submission, note: NOTE, receivedAt: now, regionId: "test-region" };

    await expect(store.save({ ...report, accountId: "user_gone" }, accountExists)).rejects.toThrow();
    expect(await readReports(harness.datafnDatabase)).toEqual([]);
  });

  it.each(["report", "note", "product"].flatMap((field) => [
    [field, "\ud83d"], [field, "\ude00"], [field, "\ude00\ud83d"]
  ]))("refuses half of a surrogate pair in the %s, which PostgreSQL would store as another character", async (field, half) => {
    expect((await send({ ...submission, [field]: `fake${half}value` })).status).toBe(400);
    expect(await readReports(harness.datafnDatabase)).toEqual([]);
  });

  it("stores whole surrogate pairs as sent", async () => {
    const note = "fake \ud83d\ude00 note";
    expect((await send({ ...submission, note })).status).toBe(201);
    expect(await readReports(harness.datafnDatabase)).toEqual([expect.objectContaining({ note })]);
  });

  it.each(["report", "note", "product"])("refuses a NUL character in the %s, which PostgreSQL cannot store", async (field) => {
    expect((await send({ ...submission, [field]: "fake\0value" })).status).toBe(400);
    expect(await readReports(harness.datafnDatabase)).toEqual([]);
  });
});

describe("diagnostic reports in the account runtimes", () => {
  const processEnv = { ...process.env };
  const ctx = () => ({ waitUntil: vi.fn(), passThroughOnException: vi.fn(), props: {} }) as unknown as ExecutionContext;
  const workerEnv = {
    DATABASE_URL: "postgres://localhost:5432/account",
    DATAFN_DATABASE_URL: "postgres://localhost:5432/sync"
  };
  let database: Database;
  let worker: typeof import("../worker.js").default;

  const runCron = () => worker.scheduled({} as ScheduledController, workerEnv, ctx());
  const logged = () => Object.values(runtime.logger).flatMap(({ mock }) => mock.calls);

  beforeAll(async () => {
    worker = (await import("../worker.js")).default;
  }, 60_000);

  beforeEach(() => {
    database = memoryAdapter({ debug: false });
    runtime.syncDatabase = database;
    vi.clearAllMocks();
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) if (!(key in processEnv)) delete process.env[key];
    Object.assign(process.env, processEnv);
  });

  it.each([
    ["Worker", async (request: Request) => worker.fetch(request, workerEnv, ctx())],
    ["Node service", async (request: Request) => {
      await importNodeService();
      const [[options]] = runtime.serve.mock.calls as unknown as [[{ fetch: Hono["fetch"] }]];
      return options.fetch(request, { incoming: { socket: { remoteAddress: "192.0.2.1" } } });
    }]
  ])("the %s stores reports in its sync database", async (_name, handle) => {
    expect((await postJson(handle, DIAGNOSTICS_PATH, {}, submission)).status).toBe(201);
    expect(await readReports(database)).toEqual([expect.objectContaining(submission)]);
  }, 60_000);

  it("the hourly run removes only reports received more than 90 days ago", async () => {
    for (const [product, age] of Object.entries({
      "one-second-over": 90 * DAY_MS + 1000,
      "exactly-90-days": 90 * DAY_MS,
      "89-days": 89 * DAY_MS
    })) {
      await saveReport(database, { product, receivedAt: new Date(now.getTime() - age) });
    }

    await runCron();

    expect((await readReports(database)).map(({ product }) => product)).toEqual(["exactly-90-days", "89-days"]);
    expect(runtime.logger.info).toHaveBeenCalledWith(
      "nucleus account expired diagnostic reports deleted", { deleted: 1 }
    );
    expectNoReportText(logged());
  });

  it("the hourly run goes on after a failed removal, then reports it", async () => {
    await saveReport(database);
    vi.spyOn(database, "deleteMany").mockRejectedValueOnce(new Error("sync database unavailable"));

    const failure = await worker.scheduled(
      {} as ScheduledController,
      { ...workerEnv, FILEFN_DELETION_MODE: "commit", DATAFN_COMMIT_EVENT_SECRET: "fake-commit-event-secret-of-32-characters" },
      ctx()
    ).catch((error: AggregateError) => error);

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toHaveLength(1);
    expect(runtime.logger.info).toHaveBeenCalledWith("nucleus account purges run", expect.anything());
    expect(runtime.logger.info).toHaveBeenCalledWith(
      "nucleus account file deletion events pending", expect.anything()
    );
    expect(runtime.logger.error).toHaveBeenCalledExactlyOnceWith(
      "nucleus account diagnostic report cleanup failed", expect.anything()
    );
    expectNoReportText(logged());
  });
});

describe("diagnostic reports in the account purge", () => {
  async function createFixture() {
    const database = memoryAdapter({ debug: false });
    const onError = vi.fn();
    for (const accountId of ["user_gone", "user_other", null]) await saveReport(database, { accountId });
    const purges = createAccountPurges({
      database: async () => database,
      regionId: "test-region",
      getSyncServer: async () => ({
        eraseNamespace: async () => ({ total: 0, pendingPlanParts: 0, pendingDirectoryTasks: 0 })
      }) as unknown as SyncServer,
      getFiles: async () => null,
      accountExists: async () => false,
      onError
    });
    await purges.enqueue("user_gone");
    expect((await purges.runDue()).waiting).toBe(1);
    vi.setSystemTime(Date.now() + SETTLE_MS);
    const accounts = async () => (await readReports(database)).map(({ accountId }) => accountId);
    return { database, purges, onError, accounts };
  }

  it("removes the deleted account's reports and no others", async () => {
    const { purges, accounts } = await createFixture();

    expect((await purges.runDue()).purged).toBe(1);
    expect(await accounts()).toEqual(["user_other", null]);
  });

  it("is retried when the reports cannot be removed", async () => {
    const { database, purges, onError, accounts } = await createFixture();
    vi.spyOn(database, "transaction").mockRejectedValueOnce(queryError());

    expect((await purges.runDue()).retrying).toBe(1);
    expect(await accounts()).toContain("user_gone");
    expect(onError).toHaveBeenCalledOnce();
    expectNoReportText(onError.mock.calls);

    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    expect((await purges.runDue()).purged).toBe(1);
    expect(await accounts()).toEqual(["user_other", null]);
  });
});
