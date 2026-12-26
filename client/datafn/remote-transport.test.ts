import "fake-indexeddb/auto";
import { createDatafnServer, type DatafnServer } from "@datafn/server";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import { logger } from "@nucleum/client/runtime/logging/logger";
import {
  datafn,
  destroyNucleumDatafn,
  initializeNucleumDatafn,
  nucleumDatafnStatus
} from "@nucleum/datafn/datafn.store";
import {
  clearCachedDatafnE2eeState,
  createDatafnE2eeSetup
} from "@nucleum/datafn/datafnE2ee.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { nucleumDatafnSchema } from "@nucleum/schema/datafn";

const LIST_ID = `kv:${Resource.navigatorHistory}`;
const TRAILS_ID = `kv:${Resource.accessTrails}`;
const NOTE_ID = "node:batch-note";
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 30 * DAY_MS;
const passphrase = ["Test", "phrase", "1!"].join("-");
const list = { version: 1, entries: { "calendar/day": { count: 1 } } };

type Batch = { ids: string[]; account: string | null; status: number; text: string };

let batches: Batch[];
let signedIn: string;
let env: string;
let server: DatafnServer;
let database: ReturnType<typeof memoryAdapter>;
let isAnswerLost: boolean;

/** Connects as `user:first`, with offline storage once this device holds its own copy of the records. */
async function connect(isOfflinabilityEnabled = true) {
  const runtime = await initializeNucleumDatafn({
    product: Product.NUCLEUM,
    account: { dataMode: UserDataMode.CLOUD, userId: "first" },
    dapId: "batch-device",
    env,
    isOfflinabilityEnabled
  });
  if (!isOfflinabilityEnabled) return runtime;
  await vi.waitFor(async () => {
    expect(await runtime.storage?.getHydrationState("kv")).toBe("ready");
    expect(await runtime.storage?.getHydrationState("node")).toBe("ready");
    expect(get(nucleumDatafnStatus).status).toBe("ready");
  }, 4000);
  return runtime;
}

const saveList = () => datafn.kv.set(Resource.navigatorHistory, list);

async function saveNote(label: string) {
  const result = await datafn.table("node").mutate({
    operation: "insert",
    id: NOTE_ID,
    record: { label, contentType: "SIMPLE_TEXT" }
  });
  expect(result).toMatchObject({ ok: true });
}

/** The record the service holds for the signed-in account. */
async function stored(resource: string, id: string) {
  const response = await server.router.handle(
    new Request("https://service.test/datafn/query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resource, version: 1, filters: { id: { eq: id } } })
    })
  );
  const { result } = await response.json();
  return result.data[0];
}

/** Sends the page list without getting an answer, then opens the app again `ms` later. */
async function saveListAndReturnAfter(ms: number, answer: string) {
  await connect();
  if (answer === "refused") signedIn = "user:second";
  else isAnswerLost = true;
  await saveList();
  await vi.waitFor(() => expect(sentWith(LIST_ID)).toHaveLength(1));
  await destroyNucleumDatafn();
  signedIn = "user:first";
  isAnswerLost = false;
  batches.length = 1;
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms });
  await connect();
}

const sentWith = (id: string) => batches.filter(({ ids }) => ids.includes(id));

beforeEach(async () => {
  batches = [];
  signedIn = "user:first";
  isAnswerLost = false;
  env = `test-${crypto.randomUUID()}`;
  database = memoryAdapter({ debug: false });
  server = await createDatafnServer({
    schema: nucleumDatafnSchema,
    database,
    authorize: () => true,
    namespaceProvider: {
      getNamespace: () => signedIn,
      getActorId: () => signedIn
    }
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const account = request.headers.get("x-nucleum-account");
    const isChange = /\/(push|mutation)$/.test(new URL(request.url).pathname);
    const text = await request.clone().text();
    const response =
      account === null || account === signedIn
        ? await server.router.handle(request)
        : Response.json(
            {
              ok: false,
              error: { code: "ACCOUNT_MISMATCH", message: "Refused", details: { path: "$" } }
            },
            { status: 403 }
          );
    if (isChange) {
      const sent = JSON.parse(text);
      const changes: { id: string }[] = sent.mutations ?? [sent].flat();
      const ids = changes.map(({ id }) => id);
      batches.push({ ids, account, status: response.status, text });
    } else {
      expect(account).toBeNull();
    }
    if (isChange && isAnswerLost) throw new TypeError("Failed to fetch");
    return response;
  });
});

afterEach(async () => {
  await destroyNucleumDatafn();
  await server.close();
  vi.useRealTimers();
  await clearCachedDatafnE2eeState();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("carries the account with several changes only when the page list is among them", async () => {
  await connect(false);
  const change = (id: string, value: object, mutationId: string) => ({
    resource: "kv", version: 1, operation: "merge", id, record: { value }, clientId: "batch-device", mutationId
  });
  await datafn.mutate([
    change(TRAILS_ID, { note: LIST_ID }, "several-1"),
    change("kv:other", {}, "several-2")
  ]);
  await datafn.mutate([change(TRAILS_ID, {}, "several-3"), change(LIST_ID, list, "several-4")]);

  expect(batches).toMatchObject([
    { ids: [TRAILS_ID, "kv:other"], account: null, status: 200 },
    { ids: [TRAILS_ID, LIST_ID], account: "user:first", status: 200 }
  ]);
  expect((await stored("kv", LIST_ID)).value).toEqual(list);
});

describe("a batch with offline storage on", () => {
  it.each([
    { name: "plain", isEncrypted: false },
    { name: "encrypted", isEncrypted: true }
  ])("carries the account of its connection only with the page list: $name", async ({ isEncrypted }) => {
    if (isEncrypted) await createDatafnE2eeSetup(passphrase, "user:first");
    await connect();
    await saveNote(`about ${LIST_ID}`);
    await vi.waitFor(() => expect(sentWith(NOTE_ID)).toHaveLength(1));
    await datafn.kv.set(Resource.accessTrails, { note: LIST_ID });
    await vi.waitFor(() => expect(sentWith(TRAILS_ID)).toHaveLength(1));
    await saveList();
    await vi.waitFor(() => expect(sentWith(LIST_ID)).toHaveLength(1));

    expect(batches.map(({ ids, account, status }) => ({ ids, account, status }))).toEqual([
      { ids: [NOTE_ID], account: null, status: 200 },
      { ids: [TRAILS_ID], account: null, status: 200 },
      { ids: [LIST_ID], account: "user:first", status: 200 }
    ]);
    expect(batches[0].text.includes("about")).toBe(!isEncrypted);
    expect(await stored("kv", LIST_ID)).toBeDefined();
  });

  it("is kept after the answer ACCOUNT_MISMATCH and sent again", async () => {
    const errorLog = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    await connect();
    signedIn = "user:second";
    await Promise.all([saveList(), saveNote("Waiting")]);
    await vi.waitFor(() => expect(sentWith(LIST_ID)).toHaveLength(1));
    expect(sentWith(LIST_ID)[0]).toMatchObject({ account: "user:first", status: 403 });
    expect(await datafn.kv.get(Resource.navigatorHistory)).toEqual(list);
    expect(await stored("kv", LIST_ID)).toBeUndefined();

    signedIn = "user:first";
    await vi.waitFor(() => expect(sentWith(LIST_ID)).toHaveLength(2), 4000);
    await vi.waitFor(() => expect(sentWith(NOTE_ID).at(-1)?.status).toBe(200), 4000);
    expect((await stored("kv", LIST_ID)).value).toEqual(list);
    expect((await stored("node", NOTE_ID)).label).toBe("Waiting");
    expect(errorLog).not.toHaveBeenCalled();
  }, 15_000);

  it("is sent with the next change after every attempt was refused", async () => {
    await connect();
    signedIn = "user:second";
    await saveList();
    await vi.waitFor(() => expect(get(nucleumDatafnStatus).status).toBe("error"), 12_000);
    expect(sentWith(LIST_ID).map(({ status }) => status)).toEqual([403, 403, 403, 403]);

    signedIn = "user:first";
    await saveNote("Next");
    await vi.waitFor(() => expect(sentWith(NOTE_ID).at(-1)?.status).toBe(200), 4000);
    expect(sentWith(LIST_ID).at(-1)).toMatchObject({
      ids: [LIST_ID, NOTE_ID], account: "user:first", status: 200
    });
    expect((await stored("kv", LIST_ID)).value).toEqual(list);
    expect((await stored("node", NOTE_ID)).label).toBe("Next");
  }, 20_000);

  it("is sent by the next connection when it was refused before", async () => {
    await connect();
    signedIn = "user:second";
    await saveList();
    await vi.waitFor(() => expect(sentWith(LIST_ID)).toHaveLength(1));
    await destroyNucleumDatafn();

    signedIn = "user:first";
    expect(await stored("kv", LIST_ID)).toBeUndefined();
    await connect();
    await vi.waitFor(() => expect(sentWith(LIST_ID).at(-1)?.status).toBe(200), 4000);
    expect(sentWith(LIST_ID).at(-1)?.account).toBe("user:first");
    expect((await stored("kv", LIST_ID)).value).toEqual(list);
  }, 10_000);

  it.each([
    { answer: "lost", age: "a day", ms: DAY_MS },
    { answer: "lost", age: "almost 30 days", ms: MAX_AGE_MS - 60_000 },
    { answer: "refused", age: "a day", ms: DAY_MS },
    { answer: "refused", age: "almost 30 days", ms: MAX_AGE_MS - 60_000 }
  ])("is sent again $age after an answer was $answer, and stored once", async ({ answer, ms }) => {
    await saveListAndReturnAfter(ms, answer);
    await vi.waitFor(() => expect(sentWith(LIST_ID)).toHaveLength(2), 4000);

    const [first, second] = sentWith(LIST_ID);
    expect(second.status).toBe(200);
    expect(JSON.parse(second.text).mutations).toEqual(JSON.parse(first.text).mutations);
    expect((await stored("kv", LIST_ID)).value).toEqual(list);
    const changes = await database.internal.findMany("__datafn_changes", []);
    expect(changes.filter(({ record_id }) => record_id === LIST_ID)).toHaveLength(1);
  });

  it("is given up 30 days after it was first sent", async () => {
    await saveListAndReturnAfter(MAX_AGE_MS + 60_000, "refused");
    await vi.waitFor(async () => {
      expect(await datafn.kv.get(Resource.navigatorHistory) ?? null).toBeNull();
      expect(get(nucleumDatafnStatus).pendingChanges).toBe(0);
    }, 4000);
    expect(sentWith(LIST_ID)).toHaveLength(1);
  });

  it("is sent after 30 days when it was never marked as sent", async () => {
    const runtime = await connect();
    const mutation = {
      resource: "kv", version: 1, operation: "merge", id: LIST_ID, record: { value: list },
      clientId: "batch-device", mutationId: "unmarked"
    };
    await runtime.storage?.changelogAppend({
      clientId: mutation.clientId,
      mutationId: mutation.mutationId,
      timestampMs: Date.now() - MAX_AGE_MS - 60_000,
      mutation
    });
    await destroyNucleumDatafn();
    expect(batches).toEqual([]);

    await connect();
    await vi.waitFor(() => expect(sentWith(LIST_ID)).toHaveLength(1), 4000);
    expect(sentWith(LIST_ID)[0]).toMatchObject({ account: "user:first", status: 200 });
    expect((await stored("kv", LIST_ID)).value).toEqual(list);
  });
});
