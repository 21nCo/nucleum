import "fake-indexeddb/auto";
import { pathToFileURL } from "node:url";
import { createDatafnClient, IndexedDbStorageAdapter } from "@datafn/client";
import type { createDatafnServer } from "@datafn/server";
import { nucleumDatafnSchema } from "@nucleum/schema/datafn";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import type { AuthFnSession } from "authfn";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startDatafnStorageServer } from "../testing/datafn-storage.js";
import { createSyncServer, type SyncServer } from "./server.js";

const subject = { actorType: "user", actorId: "user:test-receipt-owner" } as const;
const session: AuthFnSession = {
  ...subject,
  subject,
  id: "test-session",
  type: "session",
  methods: [],
  scopes: ["*"]
};
const originalLabel = "Saved before the upgrade";
const laterLabel = "Edited after the upgrade";
const clientId = "test-receipt-client";
const retry = {
  id: "linkTag:test-lost-ack",
  clientId,
  mutationId: "test-original-merge",
  operation: "merge",
  resource: "linkTag",
  version: 1,
  record: { label: originalLabel }
} as const;
const receiptTable = "__datafn_idempotency";
const rollbackModule = process.env.DATAFN_TEST_ROLLBACK_SERVER;

describe("Nucleum DataFn legacy receipt transition", () => {
  let database: ReturnType<typeof memoryAdapter>;
  let server: SyncServer;

  const request = (path: string, body: unknown) => server.router.handle(
    new Request(`http://localhost/datafn/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    })
  );
  const changes = () => database.internal.findMany("__datafn_changes", [
    { field: "record_id", op: "eq", value: retry.id }
  ]);
  const expectLabel = async (label: string) => {
    const response = await request("query", { resource: retry.resource, version: 1, select: ["label"] });
    expect(await response.json()).toMatchObject({ result: { data: [{ label }] } });
  };
  const writeLaterEdit = async () => {
    const edited = await request("mutation", {
      ...retry, mutationId: "test-later-edit", record: { label: laterLabel }
    });
    expect(await edited.json()).toMatchObject({ result: { ok: true } });
  };

  beforeEach(async () => {
    vi.stubEnv("DATAFN_LEGACY_RECEIPT_TRANSITION_UNTIL", new Date(Date.now() + 86_400_000).toISOString());
    database = memoryAdapter({ debug: false });
    server = await createSyncServer({
      database,
      auth: { authenticate: () => session, authorizeMutation: async () => session },
      rateLimit: false
    });
    const committed = await request("mutation", {
      ...retry, operation: "insert", mutationId: "test-fixture-insert", record: { label: "Before the original merge" }
    });
    expect(await committed.json()).toMatchObject({ result: { ok: true } });

    const priorReceipts = new Set((await database.internal.findMany(receiptTable, [])).map(({ id }) => id));
    const original = await request("mutation", retry);
    expect(await original.json()).toMatchObject({ result: { ok: true, affectedIds: [retry.id] } });
    const scopedReceipts = (await database.internal.findMany(receiptTable, [])).filter(({ id }) => !priorReceipts.has(id));
    expect(scopedReceipts).toHaveLength(1);
    const [scoped] = scopedReceipts;
    await database.internal.delete(receiptTable, [{ field: "id", op: "eq", value: scoped.id }]);
    await database.internal.create(receiptTable, {
      id: `datafn:${clientId}:${retry.mutationId}`,
      namespace: "datafn",
      client_id: clientId,
      mutation_id: retry.mutationId,
      result: JSON.stringify({ ok: true, mutationId: retry.mutationId, affectedIds: [retry.id] }),
      created_at: scoped.created_at
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await server?.close();
  });

  it("acknowledges a lost response without writing another change", async () => {
    const committed = await changes();
    expect(committed).toHaveLength(2);
    const response = await request("mutation", retry);
    expect(await response.json()).toMatchObject({ result: { ok: true, deduped: true, affectedIds: [retry.id] } });
    expect(await changes()).toEqual(committed);
    await expectLabel(originalLabel);
  });

  it.each(["mutation", "push"])("preserves a later edit when the original change is retried on /%s", async (path) => {
    await writeLaterEdit();
    const committed = await changes();
    expect(committed).toHaveLength(3);

    const response = await request(path, path === "push" ? { clientId, mutations: [retry] } : retry);
    const result = path === "push"
      ? { applied: [retry.mutationId] }
      : { ok: true, deduped: true };
    expect(await response.json()).toMatchObject({ result });
    expect(await changes()).toEqual(committed);
    await expectLabel(laterLabel);
  });

  it.each(["mutation", "push"])("preserves a later edit after the legacy cutoff on /%s", async (path) => {
    await writeLaterEdit();
    const committed = await changes();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(process.env.DATAFN_LEGACY_RECEIPT_TRANSITION_UNTIL!));

    const response = await request(path, path === "push" ? { clientId, mutations: [retry] } : retry);
    const error = { code: "CONFLICT", message: expect.stringContaining("legacy-receipt-cutoff") };
    const envelope = path === "push"
      ? { result: { applied: [], errors: [{ ...error, retryable: false }] } }
      : { ok: false, error };
    expect(await response.json()).toMatchObject(envelope);
    expect(await changes()).toEqual(committed);
    await expectLabel(laterLabel);
  });

  it("rejects a receipt that cannot be attributed to the requested record without changing either row", async () => {
    const committed = await changes();
    const response = await request("push", {
      clientId, mutations: [{ ...retry, id: "linkTag:test-other-record" }]
    });
    expect(await response.json()).toMatchObject({
      result: { applied: [], errors: [{ code: "CONFLICT", retryable: false }] }
    });
    expect(await changes()).toEqual(committed);
    const rows = await request("query", { resource: retry.resource, version: 1, select: ["id", "label"] });
    expect(await rows.json()).toMatchObject({ result: { data: [{ id: retry.id, label: originalLabel }] } });
  });

  it("sends a never-sent edit and holds an unmarked edit after reconnecting 13 hours later", async () => {
    const clientClock = Date.now();
    const editedLabel = "Only on this device";
    const offlineEdit = { ...retry, mutationId: "test-outbox-reconnect", record: { label: editedLabel } };
    const unmarkedEdit = { ...offlineEdit, id: "linkTag:test-unmarked", mutationId: "test-outbox-unmarked" };
    const storage = IndexedDbStorageAdapter.create({
      dbName: "test-outbox-reconnect", schema: nucleumDatafnSchema
    });
    const client = createDatafnClient({
      schema: nucleumDatafnSchema, storage, clientId, namespace: subject.actorId,
      getTimestamp: () => clientClock,
      sync: {
        mode: "sync", offlinability: true, ws: false, remote: "http://localhost/datafn",
        http: { fetch: (input, init) => server.router.handle(new Request(input, init)) }
      }
    });
    try {
      await storage.setHydrationState(retry.resource, "hydrating");
      await storage.setHydrationState(retry.resource, "ready");
      for (const mutation of [offlineEdit, unmarkedEdit]) {
        await storage.upsertRecord(mutation.resource, { id: mutation.id, label: editedLabel });
        await storage.changelogAppend({
          clientId,
          mutationId: mutation.mutationId,
          timestampMs: clientClock - 13 * 60 * 60 * 1000,
          ...(mutation === offlineEdit && { sentAt: null }),
          mutation
        });
      }

      await client.sync.schedulePush();
      await expect.poll(async () => client.sync.refreshStatus(), {
        message: "The outbox should send the marked edit and leave only the unmarked edit pending"
      }).toMatchObject({ pendingChanges: 1, needsReview: 1 });
      expect(await storage.getRecord(retry.resource, retry.id)).toMatchObject({ label: editedLabel });
      expect(await storage.getRecord(retry.resource, unmarkedEdit.id)).toMatchObject({ label: editedLabel });
      expect(await client.sync.listHeldEdits()).toEqual([expect.objectContaining({ mutationId: unmarkedEdit.mutationId })]);
      await expectLabel(editedLabel);
    } finally {
      await client.destroy();
      await storage.close();
    }
  });

  it.runIf(rollbackModule)("matches the scoped receipt on the previous published server", async () => {
    const transition = await request("mutation", retry);
    expect(await transition.json()).toMatchObject({ result: { ok: true, deduped: true } });
    const committed = await changes();
    await server.close();

    const { createDatafnServer: createPreviousServer } = await import(
      pathToFileURL(rollbackModule!).href
    ) as { createDatafnServer: typeof createDatafnServer };
    const previous = await startDatafnStorageServer(database, createPreviousServer);
    try {
      const replay = await previous.executor.mutate(retry, { namespace: subject.actorId });
      expect(replay).toMatchObject({ ok: true, deduped: true, affectedIds: [retry.id] });
      expect(await changes()).toEqual(committed);
    } finally {
      await previous.close();
    }
  });
});
