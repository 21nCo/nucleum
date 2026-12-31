import "fake-indexeddb/auto";
import type { DatafnE2eeProvider } from "@datafn/client";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import { logger } from "@nucleum/client/runtime/logging/logger";
import type { NucleumDatafnE2eeSettings } from "@nucleum/datafn/e2ee.type";
import { getDapId } from "@nucleum/persistence/device-id";
import { resolveAccountUserNamespace } from "../../services/account/src/datafn/namespace";
import { createSyncServer, type SyncServer } from "../../services/account/src/datafn/server";
import { fileTestSession } from "../../services/account/src/testing/file-deletion-server";
import { postJson } from "../../services/account/src/testing/interface-requests";
import {
  datafn,
  datafnRuntime,
  destroyNucleumDatafn,
  disableNucleumDatafnE2ee,
  enableNucleumDatafnE2ee,
  initializeNucleumDatafn,
  initializeNucleumPublicLinkDatafn,
  nucleumDatafnStatus
} from "./datafn.store";
import {
  clearCachedDatafnE2eeState,
  createDatafnE2eeSetup,
  DATAFN_E2EE_KV_KEY,
  getCachedDatafnE2eeProvider,
  getLocalDatafnE2eeSettings,
  persistDatafnE2eeSettings
} from "./datafnE2ee.store";

const ACCOUNT_HEADER = "x-nucleum-account";
const ACTOR_HEADER = "x-test-actor";
const FIRST = "test-first";
const SECOND = "test-second";
const NOTE = "node:test-note";
const NEXT = "node:test-next-note";
const NOTE_LABEL = "Test note";
const PASSPHRASE = ["Test", "passphrase", "1!"].join("-");

type RequestResult = {
  path: string;
  account: string | null;
  status: number;
  body: string;
};

let server: SyncServer;
let signedIn: string;
let requests: RequestResult[];
let env: string;

const handle = (request: Request) => server.router.handle(request);

async function connect(
  isOfflinabilityEnabled = false,
  userId = FIRST,
  waitForNotes = isOfflinabilityEnabled
) {
  const runtime = await initializeNucleumDatafn({
    product: Product.NUCLEUM,
    account: { dataMode: UserDataMode.CLOUD, userId },
    dapId: "test-device",
    env,
    isOfflinabilityEnabled
  });
  if (waitForNotes) {
    await vi.waitFor(async () => {
      expect(await runtime.storage?.getHydrationState("node")).toBe("ready");
    }, 4000);
  }
  return runtime;
}

const note = (id = NOTE) => ({
  resource: "node" as const,
  version: 1,
  operation: "insert" as const,
  id,
  record: { label: NOTE_LABEL, contentType: "SIMPLE_TEXT" }
});

const save = (id = NOTE) => datafn.table("node").mutate(note(id));
const account = () => resolveAccountUserNamespace(FIRST);
const readNote = (id: string) => datafn.node.query({ filters: { id } });
const saveBatch = () => datafn.mutate([note(), note(NEXT)]);

async function stored(owner: string, id: string, resource = "node") {
  const response = await postJson(handle, "/datafn/query", { [ACTOR_HEADER]: owner }, {
    resource, version: 1, filters: { id: { eq: id } }
  });
  expect(response.status).toBe(200);
  const { result } = await response.json();
  expect(result.data.length).toBeLessThanOrEqual(1);
  return result.data[0];
}

const writes = (path: string, id = NOTE) =>
  requests.filter((request) => request.path === `/datafn/${path}` && request.body.includes(id));

async function installEncryptionSettings() {
  const { settings } = await createDatafnE2eeSetup(PASSPHRASE, account());
  await persistDatafnE2eeSettings(account(), { ...settings, recoveryRequired: "restore-remote" });
  await connect(true);
  return settings;
}

type Settings = NucleumDatafnE2eeSettings;
type Envelope = Parameters<DatafnE2eeProvider["decrypt"]>[0]["envelope"];
type EncryptionCase = {
  name: string;
  encrypted: boolean;
  starts: number;
  refuses?: "copy" | "copy and way back";
  act: () => Promise<unknown>;
  expected: (before: Settings | null, after: Settings | null) => Promise<unknown[]> | unknown[];
};

const SETTINGS = `kv:${DATAFN_E2EE_KV_KEY}`;
const REFUSED = "Test copy refused";
const text = expect.any(String);

const settingsRead = {
  path: "/datafn/query",
  account: null,
  body: {
    resource: "kv", version: 1, filters: { id: { eq: SETTINGS } }, select: ["id", "value"]
  }
};

/** Every start asks who is signed in before and after it reads the encryption setting. */
const startQuestions = (starts: number) =>
  Array.from({ length: starts * 2 }, () => ({ path: "/auth/session", account: null, body: "" }));

const settingsSave = (value: unknown, clientId: string | null) => ({
  path: "/datafn/mutation",
  account: account(),
  body: {
    resource: "kv", version: 1, operation: "merge", id: SETTINGS, record: { value },
    clientId, mutationId: expect.stringMatching(/^kv-set-/)
  }
});

const copy = (...records: { resource: string; id: string; record: unknown }[]) => ({
  path: "/datafn/push",
  account: account(),
  body: {
    clientId: "test-device",
    mutations: records.map((record) => ({
      ...record, version: 1, operation: "replace", clientId: "test-device",
      mutationId: expect.stringContaining(`cloneup:rec:${record.resource}:${record.id}:`)
    }))
  }
});

function noteCopy(keyRef?: string) {
  const field = (value: unknown) =>
    keyRef ? { __datafnE2ee: 1, alg: "AES-GCM", keyRef, iv: text, data: { value } } : value;
  return copy({
    resource: "node",
    id: NOTE,
    record: {
      label: field(NOTE_LABEL), contentType: field("SIMPLE_TEXT"),
      isStarred: field(false), isLocked: field(false), isArchived: false
    }
  });
}

const keyValueCopy = (settings: Settings | null) => copy(
  { resource: "kv", id: "kv:migration:node-md-child-order-v1", record: { value: true } },
  ...(settings ? [{ resource: "kv", id: SETTINGS, record: { value: settings } }] : [])
);

const turnedOff = { version: 1, enabled: false, updatedAt: expect.any(Number) };
const turnedOn = (keyRef?: string) => ({
  version: 1, enabled: true, keyRef, iterations: 250000, updatedAt: expect.any(Number),
  salt: text, wrapIv: text, wrappedDek: text
});

async function restart() {
  await destroyNucleumDatafn();
  await connect(true);
}

const encryptionCases: EncryptionCase[] = [
  { name: "start", encrypted: true, starts: 1, act: restart, expected: () => [settingsRead] },
  {
    name: "turn on",
    encrypted: false,
    starts: 1,
    act: () => enableNucleumDatafnE2ee(PASSPHRASE),
    expected: async (_, after) => [
      settingsSave(turnedOn(after?.keyRef), await getDapId()),
      settingsRead,
      noteCopy(after?.keyRef),
      keyValueCopy(null)
    ]
  },
  {
    name: "turn off",
    encrypted: true,
    starts: 1,
    act: disableNucleumDatafnE2ee,
    expected: async (before) => [
      settingsSave(turnedOff, await getDapId()),
      noteCopy(),
      keyValueCopy(before),
      settingsRead
    ]
  },
  {
    name: "way back after a refused turn-off",
    encrypted: true,
    starts: 0,
    refuses: "copy",
    act: () => expect(disableNucleumDatafnE2ee()).rejects.toThrow(REFUSED),
    expected: async (before) => [
      settingsSave(turnedOff, await getDapId()),
      noteCopy(),
      settingsSave(before, await getDapId())
    ]
  },
  {
    name: "way back at the next start",
    encrypted: true,
    starts: 1,
    refuses: "copy and way back",
    act: async () => {
      await expect(disableNucleumDatafnE2ee()).rejects.toThrow();
      vi.mocked(server.router.handle).mockRestore();
      await restart();
    },
    expected: async (before) => [
      settingsSave(turnedOff, await getDapId()),
      noteCopy(),
      settingsSave(before, await getDapId()),
      settingsRead,
      settingsRead,
      settingsSave(before, "test-device")
    ]
  }
];

/** Answers copies and pulls itself, so that background updates cannot change what is sent. */
function fixAnswers(refuses: EncryptionCase["refuses"]) {
  const send = server.router.handle;
  let copyRefused = false;
  vi.spyOn(server.router, "handle").mockImplementation(async (request) => {
    const { pathname } = new URL(request.url);
    const isCopy = pathname === "/datafn/push";
    const isWayBack = copyRefused && pathname === "/datafn/mutation";
    if ((isCopy && refuses) || (isWayBack && refuses === "copy and way back")) {
      copyRefused = true;
      const error = { code: "BAD_REQUEST", message: REFUSED };
      return Response.json({ ok: false, error }, { status: 400 });
    }
    if (isCopy) return Response.json({ ok: true, result: { ok: true, errors: [], cursor: "0" } });
    if (pathname === "/datafn/pull") {
      const result = { ok: true, records: {}, deleted: {}, cursors: {}, hasMore: false };
      return Response.json({ ok: true, result });
    }
    return send(request);
  });
}

/** Opens the encrypted fields of a sent record with the key of `settings`. */
async function openRecord(
  { resource, id, record }: { resource: string; id: string; record: Record<string, unknown> },
  settings: Settings | null
) {
  const provider = await getCachedDatafnE2eeProvider(settings);
  const fields = Object.entries(record).map(async ([field, value]) => {
    const envelope = value as Envelope | null;
    if (!provider || !envelope?.__datafnE2ee) return [field, value];
    const aad = new TextEncoder().encode(`datafn-e2ee:v1:${resource}:${id}:${field}`);
    const data = new TextDecoder().decode(await provider.decrypt({ resource, id, field, envelope, aad }));
    return [field, { ...envelope, data: JSON.parse(data) }];
  });
  return Object.fromEntries(await Promise.all(fields));
}

/**
 * Lists what was sent, with encrypted fields opened. Leaves out DataFn's own notes for its search
 * index and its background reads: clones, and pulls with a cursor for each table. What does not go
 * to DataFn is left out too, and has to be exactly the questions of `starts` starts.
 */
async function sentRequests(settings: Settings | null, starts: number) {
  const isDatafn = ({ path }: RequestResult) => path.startsWith("/datafn/");
  const others = requests.filter((request) => !isDatafn(request));
  expect(others.map(({ path, account, body }) => ({ path, account, body }))).toEqual(startQuestions(starts));
  const sent = requests.filter(isDatafn)
    .map(({ path, account, body }) => ({ path, account, body: JSON.parse(body) }));
  const isRead = (path: string) => path === "/datafn/clone" || path === "/datafn/pull";
  expect(sent.filter(({ path, account }) => isRead(path) && account)).toEqual([]);
  const listed = sent.filter(({ path, body }) =>
    path !== "/datafn/clone" && !(path === "/datafn/pull" && body.cursors)
  );
  for (const { path, body } of listed) {
    if (path !== "/datafn/push") continue;
    body.mutations = body.mutations.filter(
      ({ id }: { id: string }) => !id.startsWith("__datafn_search_index:")
    );
    for (const mutation of body.mutations) mutation.record = await openRecord(mutation, settings);
  }
  return listed;
}

beforeEach(async () => {
  server = await createSyncServer({
    database: memoryAdapter({ debug: false }),
    rateLimit: false,
    auth: {
      authenticate: (request) => {
        const actor = request.headers.get(ACTOR_HEADER);
        return actor ? fileTestSession(actor) : null;
      },
      authorizeMutation: async () => fileTestSession(signedIn)
    }
  });
  signedIn = FIRST;
  requests = [];
  env = `test-${crypto.randomUUID()}`;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { pathname: path } = new URL(request.url);
    const body = await request.clone().text();
    request.headers.set(ACTOR_HEADER, signedIn);
    const response = await handle(request);
    requests.push({ path, account: request.headers.get(ACCOUNT_HEADER), status: response.status, body });
    return response;
  });
});

afterEach(async () => {
  await destroyNucleumDatafn();
  await datafn.switchContext({ sync: { mode: "local-only" }, storage: null });
  await clearCachedDatafnE2eeState();
  await server.close();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("every save carries its account", () => {
  it.each([false, true])("uses the server namespace with a prefixed user ID: %s", async (prefixed) => {
    await connect(false, prefixed ? account() : FIRST);
    expect(await save()).toMatchObject({ ok: true });
    const transaction = await datafn.transact({
      atomic: true,
      steps: [NEXT, "node:test-third-note"].map((id) => ({ mutation: note(id) }))
    });
    expect(transaction).toMatchObject({ ok: true });
    expect(writes("mutation")).toMatchObject([{ account: account(), status: 200 }]);
    expect(writes("transact", NEXT)).toMatchObject([{ account: account(), status: 200 }]);
    expect((await readNote(NEXT)).data).toMatchObject([{ label: NOTE_LABEL }]);
    const reads = requests.filter(({ path }) => path === "/datafn/query");
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every(({ account }) => account === null)).toBe(true);
  });

  it.each([false, true])("carries the account of a batch with encryption enabled: %s", async (encrypted) => {
    if (encrypted) await createDatafnE2eeSetup(PASSPHRASE, account());
    await connect(true);
    expect(await saveBatch()).toMatchObject([{ ok: true }, { ok: true }]);
    await vi.waitFor(() => {
      expect(writes("push")).toMatchObject([{ account: account(), status: 200 }]);
    }, 4000);
    const [{ body }] = writes("push");
    expect(JSON.parse(body).mutations.map(({ id }: { id: string }) => id)).toEqual([NOTE, NEXT]);
    expect(body.includes(NOTE_LABEL)).toBe(!encrypted);
    expect(await stored(FIRST, NOTE)).toBeDefined();
    expect(await stored(FIRST, NEXT)).toBeDefined();
  });

  it("keeps a refused batch and sends it again on reconnect", async () => {
    const errorLog = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const runtime = await connect(true);
    signedIn = SECOND;
    expect(await saveBatch()).toMatchObject([{ ok: true }, { ok: true }]);
    await vi.waitFor(() => {
      expect(writes("push").at(-1)).toMatchObject({ account: account(), status: 403 });
    }, 4000);
    expect(await runtime.storage?.changelogList()).toMatchObject([
      { mutation: { id: NOTE } }, { mutation: { id: NEXT } }
    ]);
    expect(await stored(SECOND, NOTE)).toBeUndefined();
    expect(await stored(SECOND, NEXT)).toBeUndefined();
    await destroyNucleumDatafn();

    signedIn = FIRST;
    expect(await stored(FIRST, NOTE)).toBeUndefined();
    await connect(true);
    const accepted = () => writes("push").filter(({ status }) => status === 200);
    await vi.waitFor(() => {
      expect(accepted()).toHaveLength(1);
      expect(get(nucleumDatafnStatus).pendingChanges).toBe(0);
    }, 4000);
    expect(JSON.parse(accepted()[0].body).mutations).toEqual(JSON.parse(writes("push")[0].body).mutations);
    for (const id of [NOTE, NEXT]) {
      expect(await stored(FIRST, id)).toMatchObject({ label: NOTE_LABEL });
    }
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("keeps a single save before notes are loaded and sends it on reconnect", async () => {
    const errorLog = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const send = globalThis.fetch;
    let releaseClone = () => {};
    const clone = new Promise<void>((resolve) => {
      releaseClone = resolve;
    });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname === "/datafn/clone") {
        const { tables } = await request.json();
        if (tables?.includes("node")) await clone;
      }
      return send(input, init);
    });
    try {
      const runtime = await connect(true, FIRST, false);
      expect(await runtime.storage?.getHydrationState("node")).not.toBe("ready");
      signedIn = SECOND;
      expect(await save()).toMatchObject({ ok: true });
      expect(writes("mutation")).toMatchObject([{ account: account(), status: 403 }]);
      expect(await runtime.storage?.changelogList()).toMatchObject([
        { mutation: { id: NOTE } }
      ]);
      expect(await stored(SECOND, NOTE)).toBeUndefined();
      expect(await stored(FIRST, NOTE)).toBeUndefined();
    } finally {
      releaseClone();
    }

    await vi.waitFor(async () => {
      expect(await get(datafnRuntime)?.storage?.getHydrationState("node")).toBe("ready");
    }, 4000);
    await destroyNucleumDatafn();
    signedIn = FIRST;
    await connect(true);
    await vi.waitFor(() => {
      expect(writes("push").filter(({ status }) => status === 200)).toMatchObject([
        { account: account(), status: 200 }
      ]);
      expect(get(nucleumDatafnStatus).pendingChanges).toBe(0);
    }, 4000);
    expect(await stored(FIRST, NOTE)).toMatchObject({ label: NOTE_LABEL });
    expect(await stored(SECOND, NOTE)).toBeUndefined();
    expect(errorLog).not.toHaveBeenCalled();
  }, 12_000);

  it("returns a refused group to its caller with offline storage enabled", async () => {
    const runtime = await connect(true);
    signedIn = SECOND;
    const transaction = { atomic: true, steps: [NOTE, NEXT].map((id) => ({ mutation: note(id) })) };
    await expect(datafn.transact(transaction)).rejects.toMatchObject({ code: "ACCOUNT_MISMATCH" });
    expect(writes("transact")).toMatchObject([{ account: account(), status: 403 }]);
    expect(await runtime.storage?.changelogList()).toEqual([]);
    expect(await stored(SECOND, NOTE)).toBeUndefined();
    expect(await stored(SECOND, NEXT)).toBeUndefined();
  });

  it("sends a refused save with a later change", async () => {
    await connect(true);
    signedIn = SECOND;
    expect(await save()).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(get(nucleumDatafnStatus).status).toBe("error"), 12_000);
    expect(writes("push").at(-1)).toMatchObject({ account: account(), status: 403 });
    expect(await stored(SECOND, NOTE)).toBeUndefined();

    signedIn = FIRST;
    expect(await save(NEXT)).toMatchObject({ ok: true });
    await vi.waitFor(() => {
      expect(writes("push").at(-1)).toMatchObject({ account: account(), status: 200 });
      expect(writes("push", NEXT).at(-1)).toMatchObject({ account: account(), status: 200 });
    }, 4000);
    expect(await stored(FIRST, NOTE)).toMatchObject({ label: NOTE_LABEL });
    expect(await stored(FIRST, NEXT)).toMatchObject({ label: NOTE_LABEL });
  }, 20_000);

  it("returns a refused direct save to the caller", async () => {
    const errorLog = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const runtime = await connect();
    signedIn = SECOND;
    await expect(save()).rejects.toMatchObject({ code: "ACCOUNT_MISMATCH" });
    expect(writes("mutation")).toMatchObject([{ account: account(), status: 403 }]);
    expect(await stored(SECOND, NOTE)).toBeUndefined();
    expect(await stored(FIRST, NOTE)).toBeUndefined();
    expect(runtime.storage).toBeUndefined();
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("carries the account with each encryption settings save", async () => {
    const settings = await installEncryptionSettings();
    const id = `kv:${DATAFN_E2EE_KV_KEY}`;
    expect(await save()).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(writes("push")).toHaveLength(1), 4000);
    requests.length = 0;
    const fetchWithSession = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(new Request(input, init).url).pathname === "/datafn/push") {
        signedIn = SECOND;
      }
      return fetchWithSession(input, init);
    });

    await expect(disableNucleumDatafnE2ee()).rejects.toMatchObject({ code: "ACCOUNT_MISMATCH" });

    expect(writes("mutation", id)).toMatchObject([
      { account: account(), status: 200 },
      { account: account(), status: 403 }
    ]);
    expect(writes("push")).toMatchObject([{ account: account(), status: 403 }]);
    expect(await getLocalDatafnE2eeSettings(account())).toMatchObject({
      keyRef: settings.keyRef,
      recoveryRequired: "restore-remote"
    });
    expect(await stored(SECOND, id, "kv")).toBeUndefined();
    expect(await stored(SECOND, NOTE)).toBeUndefined();
  });

  it.each(encryptionCases)(
    "adds only the account to the encryption requests: $name",
    async ({ encrypted, starts, refuses, act, expected }) => {
      vi.spyOn(logger, "error").mockImplementation(() => undefined);
      const before = encrypted ? await installEncryptionSettings() : null;
      const runtime = await connect(true);
      await vi.waitFor(async () => {
        expect(await runtime.storage?.getHydrationState("kv")).toBe("ready");
      }, 4000);
      expect(await save()).toMatchObject({ ok: true });
      await vi.waitFor(() => {
        expect(writes("push")).toHaveLength(1);
        expect(get(nucleumDatafnStatus).pendingChanges).toBe(0);
      }, 4000);
      fixAnswers(refuses);
      requests.length = 0;

      await act();

      const after = await getLocalDatafnE2eeSettings(account());
      expect(await sentRequests(after, starts)).toEqual(await expected(before, after));
    },
    12_000
  );

  it.each([undefined, "test-local-user"])("keeps local saves on-device: %s", async (userId) => {
    await initializeNucleumDatafn({
      product: Product.NUCLEUM,
      account: { dataMode: UserDataMode.LOCAL, userId },
      dapId: "test-device",
      env
    });
    expect(await save()).toMatchObject({ ok: true });
    expect((await readNote(NOTE)).data).toMatchObject([{ label: NOTE_LABEL }]);
    expect(requests).toEqual([]);
  });

  it("leaves the account off public-link requests", async () => {
    await initializeNucleumPublicLinkDatafn({ token: "test-public-link", region: "insouth" });
    await expect(save()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes("mutation")).toMatchObject([{ account: null, status: 403 }]);
  });
});
