import "fake-indexeddb/auto";
import { createDatafnServer } from "@datafn/server";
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
const passphrase = ["Test", "phrase", "1!"].join("-");
const list = { version: 1, entries: { "calendar/day": { count: 1 } } };

type Batch = { ids: string[]; account: string | null; status: number; text: string };

let batches: Batch[];
let signedIn: string;
let env: string;
let handle: (request: Request) => Promise<Response>;

/** Connects as `user:first` and waits until this device holds its own copy of the records. */
async function connect() {
  const { storage } = await initializeNucleumDatafn({
    product: Product.NUCLEUM,
    account: { dataMode: UserDataMode.CLOUD, userId: "first" },
    dapId: "batch-device",
    env,
    isOfflinabilityEnabled: true
  });
  await vi.waitFor(async () => {
    expect(await storage?.getHydrationState("kv")).toBe("ready");
    expect(await storage?.getHydrationState("node")).toBe("ready");
    expect(get(nucleumDatafnStatus).status).toBe("ready");
  }, 4000);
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
  const response = await handle(
    new Request("https://service.test/datafn/query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resource, version: 1, filters: { id: { eq: id } } })
    })
  );
  const { result } = await response.json();
  return result.data[0];
}

const sentWith = (id: string) => batches.filter(({ ids }) => ids.includes(id));

beforeEach(async () => {
  batches = [];
  signedIn = "user:first";
  env = `test-${crypto.randomUUID()}`;
  const server = await createDatafnServer({
    schema: nucleumDatafnSchema,
    database: memoryAdapter({ debug: false }),
    authorize: () => true,
    namespaceProvider: {
      getNamespace: () => signedIn,
      getActorId: () => signedIn
    }
  });
  handle = (request) => server.router.handle(request);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const account = request.headers.get("x-nucleum-account");
    const isBatch = new URL(request.url).pathname.endsWith("/push");
    const text = await request.clone().text();
    const response =
      account === null || account === signedIn
        ? await handle(request)
        : Response.json(
            {
              ok: false,
              error: { code: "ACCOUNT_MISMATCH", message: "Refused", details: { path: "$" } }
            },
            { status: 403 }
          );
    if (isBatch) {
      const ids = JSON.parse(text).mutations.map(({ id }: { id: string }) => id);
      batches.push({ ids, account, status: response.status, text });
    } else {
      expect(account).toBeNull();
    }
    return response;
  });
});

afterEach(async () => {
  await destroyNucleumDatafn();
  await clearCachedDatafnE2eeState();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
});
