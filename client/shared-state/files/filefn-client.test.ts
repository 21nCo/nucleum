import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import account from "@nucleum/client/runtime/account/account.store";
import {
  UserDataMode,
  UserSessionType,
  type UserAccount
} from "@nucleum/client/runtime/account/account.type";
import {
  clearStoredCloudAuthState,
  resolveAuthSession
} from "@nucleum/client/runtime/account/auth";
import { resolveAccountCookiePrefix } from "@nucleum/client/runtime/account/network";
import { clientStorage } from "@nucleum/persistence/client-storage";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import { OPFSStore } from "@filefn/client";
import { createFakeLocks, createFakeOpfs } from "../../../tests/fixtures/opfs";
import {
  enqueueFile,
  markQueuedFileCommitted,
  resolveAccountFileQueueDir,
  resolveQueuedFileUrl
} from "./file-queue";

const createdConfigs = vi.hoisted(() => [] as Array<Record<string, any>>);

vi.mock("@filefn/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@filefn/client")>();
  return {
    ...actual,
    createFileFnClient: (
      config: Parameters<typeof actual.createFileFnClient>[0]
    ) => {
      createdConfigs.push(config);
      return actual.createFileFnClient(config);
    }
  };
});

const accountFileIds = vi.hoisted(() => new Map<string, Set<string>>());

vi.mock("@nucleum/datafn/datafn.store", async () => {
  const { get, writable } = await import("svelte/store");
  const datafnRuntime = writable<{ namespace: string; remoteUrl: string } | null>(
    null
  );
  return {
    datafnRuntime,
    datafn: {
      currentNamespace: () => get(datafnRuntime)?.namespace,
      file: {
        query: async ({ filters: { fileId } }: { filters: { fileId: string } }) => ({
          data: accountFileIds.get(get(datafnRuntime)?.namespace ?? "")?.has(fileId)
            ? [{ fileId }]
            : []
        })
      }
    }
  };
});

const { datafnRuntime } = await import("@nucleum/datafn/datafn.store");
const { getFileFnClient, resolveFileQueueDirs } = await import("./filefn-client");

const signedOut: UserAccount = {
  dataMode: UserDataMode.NONE,
  sessionType: UserSessionType.UNDETERMINED
};

function cloudAccount(userId: string, region?: string): UserAccount {
  return {
    dataMode: UserDataMode.CLOUD,
    sessionType: UserSessionType.RETURNING,
    userId,
    userInfo: {
      id: `user:${userId}`,
      email: `${userId}@example.test`,
      nickName: userId,
      joinDate: new Date(0),
      lastLogin: new Date(0),
      region
    }
  };
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

const opfs = createFakeOpfs();

let onLine: ReturnType<typeof vi.spyOn>;

function goOffline() {
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: { getDirectory: opfs.getDirectory }
  });
  onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: () => "blob:staged",
      revokeObjectURL: () => undefined
    })
  );
}

/** Returns a text file that can be read, which jsdom's File cannot. */
function textFile(name: string) {
  return Object.assign(new File(["hello"], name, { type: "text/plain" }), {
    arrayBuffer: async () => new TextEncoder().encode("hello").buffer
  });
}

/** Goes back online and announces it, as the browser does on reconnect. */
function reconnect() {
  onLine.mockReturnValue(true);
  window.dispatchEvent(new Event("online"));
}

/** Stages an account file with the reference it would reopen from DataFn. */
async function stageAccountFile(userId: string, fileId = "file_reloaded") {
  const dir = resolveAccountFileQueueDir(userId);
  const namespace = `user:${userId}`;
  const references = accountFileIds.get(namespace) ?? new Set<string>();
  references.add(fileId);
  accountFileIds.set(namespace, references);
  await enqueueFile(dir, {
    fileId,
    fileName: "staged.txt",
    contentType: "text/plain",
    blob: textFile("staged.txt")
  });
  await markQueuedFileCommitted(dir, fileId);
  return fileId;
}

/** The durable entries of an account's Nucleum queue. */
function accountEntries(userId: string) {
  return opfs.list(resolveAccountFileQueueDir(userId))
    .filter((name) => name.startsWith("queued_"));
}

function bindRecords(userId: string, region: string) {
  datafnRuntime.set({
    namespace: `user:${userId}`,
    remoteUrl: `https://account-${region}-dev.nucleum.app/datafn`
  } as NonNullable<Parameters<typeof datafnRuntime.set>[0]>);
}

function holdRequest() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

function installWebLocks() {
  const locks = createFakeLocks();
  const passes: Promise<unknown>[] = [];
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      ...locks,
      request: (...args: Parameters<LockManager["request"]>) => {
        const pass = locks.request(...args);
        if (args[0].startsWith("nucleum-file-queue-replay:")) passes.push(pass);
        return pass;
      }
    }
  });
  return passes;
}

const tabs: Array<{ account: typeof account }> = [];

/** Opens another tab of the app: its own modules over the shared browser. */
async function openTab() {
  vi.resetModules();
  const tab = {
    getFileFnClient: (await import("./filefn-client")).getFileFnClient,
    account: (await import("@nucleum/client/runtime/account/account.store"))
      .default
  };
  tabs.push(tab);
  return tab;
}

/**
 * Serves single-part uploads keyed per authority and records which sessions
 * completed. A lost init response leaves its session available for replay.
 */
function serveUploadSessions(initGate: Promise<void> = Promise.resolve()) {
  const inits: string[] = [];
  const keys: (string | null)[] = [];
  const sessions = new Map<string, { id: string; fileId: string }>();
  const versions = new Set<string>();
  const files = new Set<string>();
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/files/upload/init")) {
      const key = new Headers(init?.headers).get("x-idempotency-key");
      const scope = `${url}:${key ?? inits.length}`;
      const fileId = JSON.parse(String(init?.body)).fileId;
      const session = sessions.get(scope) ?? { id: `session-${sessions.size + 1}`, fileId };
      sessions.set(scope, session);
      inits.push(url);
      keys.push(key);
      await Promise.race([
        initGate,
        new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason))
        )
      ]);
      return jsonResponse({
        uploadSessionId: session.id,
        status: "pending",
        totalParts: 1,
        chunkSizeBytes: 5
      });
    }
    const session = /\/upload\/([^/]+)\//.exec(url)?.[1] ?? "";
    if (url.endsWith("/parts/1/sign")) {
      return jsonResponse({ url: `/upload/${session}/parts/1/data` });
    }
    if (url.endsWith("/parts/1/data")) {
      return jsonResponse({ etag: "etag-1", recorded: true });
    }
    if (url.endsWith(`/upload/${session}/complete`)) {
      const stored = [...sessions.values()].find(({ id }) => id === session)!;
      versions.add(session);
      files.add(stored.fileId);
      return jsonResponse({ fileId: stored.fileId, versionId: `version-${session}` });
    }
    return new Response(null, { status: 404 });
  });
  return { inits, keys, versions, files };
}

/** Stages an upload into an account's queue as a previous page load did. */
function stageBeforeReload(userId: string) {
  return new OPFSStore({
    rootDir: `filefn-pending-uploads-${userId}`
  }).stagePendingUpload({
    uploadSessionId: "offline_reloaded",
    fileId: "file_reloaded",
    policy: "attachment",
    fileName: "reloaded.txt",
    size: 5,
    mimeType: "text/plain",
    fileData: new TextEncoder().encode("hello").buffer,
    createdAt: new Date(0).toISOString(),
    retryCount: 0
  });
}

const ACCOUNT_URL_TEMPLATE = "https://account-{region}-dev.nucleum.app";
let csrfCookie = "";
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubEnv("VITE_ACCOUNT_BASE_URL_TEMPLATE", ACCOUNT_URL_TEMPLATE);
  csrfCookie = `${resolveAccountCookiePrefix("insouth")}.csrf`;
  opfs.clear();
  accountFileIds.clear();
  createdConfigs.length = 0;
  fetchMock = vi.fn(async () => jsonResponse({ fileId: "file-1" }));
  vi.stubGlobal("fetch", fetchMock);
  document.cookie = `${csrfCookie}=csrf-token; path=/`;
});

afterEach(async () => {
  account.set(signedOut);
  for (const tab of tabs.splice(0)) tab.account.set(signedOut);
  datafnRuntime.set(null);
  Reflect.deleteProperty(navigator, "locks");
  document.cookie = `${csrfCookie}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  await clientStorage.remove(ClientStorageKey.REGION);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "storage");
});

describe("FileFn client runtime", () => {
  it("leaves both accounts' legacy queue bytes and metadata untouched at startup and sign-out", async () => {
    goOffline();
    onLine.mockReturnValue(true);
    await stageBeforeReload("user-a");
    await stageBeforeReload("user-b");
    const users = ["user-a", "user-b"];
    const snapshot = () => users.map((userId) => {
      const dir = `filefn-pending-uploads-${userId}`;
      const entry = "offline_reloaded";
      return {
        entries: opfs.list(dir),
        metadata: opfs.read(dir, entry, "metadata.json"),
        bytes: opfs.read(dir, entry, "data.bin")
      };
    });
    const before = snapshot();
    for (const entry of before) {
      expect(entry.entries).toEqual(["offline_reloaded"]);
      expect(entry.metadata?.byteLength).toBeGreaterThan(0);
      expect(new TextDecoder().decode(entry.bytes)).toBe("hello");
    }

    account.set(cloudAccount("user-a", "useast"));
    const client = await getFileFnClient();
    expect(createdConfigs[0].offline).toEqual({ enabled: false });
    await expect(
      client!.getPendingLocalDescriptor("file_reloaded")
    ).resolves.toBeNull();
    expect(snapshot()).toEqual(before);

    account.set(signedOut);
    expect(await getFileFnClient()).toBeNull();
    expect(snapshot()).toEqual(before);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates one client per account on the regional authority with the AuthFn cookie and CSRF transport", async () => {
    account.set(cloudAccount("user-a", "useast"));

    const client = await getFileFnClient();
    expect(client).not.toBeNull();
    expect(await getFileFnClient()).toBe(client);
    expect(createdConfigs).toHaveLength(1);
    expect(createdConfigs[0]).toMatchObject({
      baseUrl: "https://account-useast-dev.nucleum.app/files",
      credentials: "include",
      offline: { enabled: false }
    });

    await client!.getFile("file-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://account-useast-dev.nucleum.app/files/file-1`);
    expect(init.credentials).toBe("include");
    expect(new Headers(init.headers).get("x-authfn-csrf")).toBe("csrf-token");
  });

  it.each([
    { status: 401, checks: 2 },
    { status: 403, checks: 1 },
    { status: 404, checks: 1 }
  ])("sends $checks session checks around a file request answered with $status", async ({ status, checks }) => {
    await clearStoredCloudAuthState();
    const sessionRequests: string[] = [];
    fetchMock.mockImplementation(async (url: string) => {
      if (new URL(url).pathname !== "/auth/session") {
        return new Response(null, { status });
      }
      sessionRequests.push(url);
      return jsonResponse({
        ok: true,
        data: { session: { actorId: "user:user-a", regionId: "insouth" } },
        requestId: "test-request"
      });
    });
    account.set(cloudAccount("user-a", "insouth"));
    await resolveAuthSession();
    await resolveAuthSession();
    expect(sessionRequests).toHaveLength(1);

    await expect((await getFileFnClient())!.getFile("file-1")).rejects.toMatchObject({ status });
    await resolveAuthSession();

    expect(sessionRequests).toHaveLength(checks);
  });

  it("uses the stored account region when the session carries none", async () => {
    await clientStorage.set(ClientStorageKey.REGION, "euwest");
    account.set(cloudAccount("user-a"));

    await getFileFnClient();
    expect(createdConfigs[0].baseUrl).toBe(
      "https://account-euwest-dev.nucleum.app/files"
    );
  });

  it("returns no client for local-only and signed-out accounts", async () => {
    account.set({
      ...cloudAccount("user-a", "useast"),
      dataMode: UserDataMode.LOCAL
    });
    expect(await getFileFnClient()).toBeNull();
    account.set(signedOut);
    expect(await getFileFnClient()).toBeNull();
    expect(createdConfigs).toHaveLength(0);
  });

  it("recreates the client on a region switch and stops the previous one", async () => {
    account.set(cloudAccount("user-a", "useast"));
    const previous = await getFileFnClient();

    account.set(cloudAccount("user-a", "euwest"));
    const next = await getFileFnClient();

    expect(next).not.toBe(previous);
    expect(createdConfigs).toHaveLength(2);
    expect(createdConfigs[1]).toMatchObject({
      baseUrl: "https://account-euwest-dev.nucleum.app/files",
      offline: { enabled: false }
    });
    await expect(previous!.getFile("file-1")).rejects.toMatchObject({
      name: "AbortError"
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await next!.getFile("file-1");
    expect(fetchMock.mock.calls[0][0]).toBe(
      `https://account-euwest-dev.nucleum.app/files/file-1`
    );
  });

  it("tears the client down on sign-out, aborting in-flight requests", async () => {
    account.set(cloudAccount("user-a", "useast"));
    const client = await getFileFnClient();
    let requestSignal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          requestSignal = init.signal ?? undefined;
          init.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason)
          );
        })
    );
    const inFlight = client!.getFile("file-1");
    await vi.waitFor(() => expect(requestSignal).toBeDefined());

    account.set(signedOut);

    await expect(inFlight).rejects.toMatchObject({ name: "AbortError" });
    expect(requestSignal?.aborted).toBe(true);
    await expect(client!.getFile("file-2")).rejects.toMatchObject({
      name: "AbortError"
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await getFileFnClient()).toBeNull();
  });

  it("gives each signed-in account only its own client and queue", async () => {
    goOffline();
    const a = await stageAccountFile("user-a", "file_accountA");
    const b = await stageAccountFile("user-b", "file_accountB");
    const { inits, files } = serveUploadSessions();

    account.set(cloudAccount("user-a", "useast"));
    const first = await getFileFnClient();
    const firstDirs = resolveFileQueueDirs();
    expect(firstDirs[0]).toBe("nucleum-file-queue-account-user-a");
    expect(await resolveQueuedFileUrl(firstDirs, b, "full")).toBeNull();
    expect(await resolveQueuedFileUrl(firstDirs, a, "full")).toBe("blob:staged");
    bindRecords("user-a", "useast");
    reconnect();
    await vi.waitFor(() => expect(accountEntries("user-a")).toEqual([]));
    expect(inits).toHaveLength(1);
    expect(files).toEqual(new Set([a]));
    expect(accountEntries("user-b")).toEqual([`queued_${b}`]);

    account.set(signedOut);
    onLine.mockReturnValue(false);
    account.set(cloudAccount("user-b", "useast"));
    const second = await getFileFnClient();
    expect(second).not.toBe(first);
    const secondDirs = resolveFileQueueDirs();
    expect(secondDirs[0]).toBe("nucleum-file-queue-account-user-b");
    expect(await resolveQueuedFileUrl(secondDirs, a, "full")).toBeNull();
    expect(await resolveQueuedFileUrl(secondDirs, b, "full")).toBe("blob:staged");
    bindRecords("user-b", "useast");
    await stageAccountFile("user-a", a);
    reconnect();
    await vi.waitFor(() => expect(accountEntries("user-b")).toEqual([]));
    expect(files).toEqual(new Set([a, b]));
    expect(inits).toHaveLength(2);
    expect(accountEntries("user-a")).toEqual([`queued_${a}`]);
  });

  it("fences the signed-out client and keeps the account's queued file", async () => {
    goOffline();
    const fileId = await stageAccountFile("user-a");
    const staged = { fileId };
    account.set(cloudAccount("user-a", "useast"));
    const client = await getFileFnClient();

    account.set(signedOut);

    const late = client!.uploadFile({
      policy: "attachment",
      file: textFile("late.txt")
    });
    await expect(late.done()).rejects.toMatchObject({ name: "AbortError" });
    late.abort();
    await expect(
      client!.getPendingLocalDescriptor(staged.fileId)
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(
      client!.resolveRenderable({
        fileId: staged.fileId,
        intent: "full",
        preferLocal: true
      })
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(client!.deleteFile(staged.fileId)).rejects.toMatchObject({
      name: "AbortError"
    });
    await expect(
      client!.downloadDescriptor(fileId)
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(() => client!.getOfflineQueue()).toThrow(
      expect.objectContaining({ name: "AbortError" })
    );
    expect(() => client!.createOfflineSync()).toThrow(
      expect.objectContaining({ name: "AbortError" })
    );
    expect(fetchMock).not.toHaveBeenCalled();

    account.set(cloudAccount("user-a", "useast"));
    const next = await getFileFnClient();
    expect(() => next!.getOfflineQueue()).toThrow(
      expect.objectContaining({ code: "FILEFN_OFFLINE_DISABLED" })
    );
    expect(accountEntries("user-a")).toEqual([`queued_${fileId}`]);
    expect(await resolveQueuedFileUrl(resolveFileQueueDirs(), fileId, "full")).toBe("blob:staged");
  });

  it("settles done() with an AbortError when the client is torn down during upload preparation", async () => {
    goOffline();
    onLine.mockReturnValue(true);
    const fileId = await stageAccountFile("user-a");
    account.set(cloudAccount("user-a", "useast"));
    const client = await getFileFnClient();
    const preparing = holdRequest();
    const started = holdRequest();
    const handle = client!.uploadFile({
      policy: "attachment",
      file: textFile("preparing.txt"),
      preprocessors: [
        {
          name: "hold-preparation",
          matches: async () => {
            started.release();
            await preparing.promise;
            return false;
          },
          process: async (context) => ({ file: context.file })
        }
      ]
    });
    const done = handle.done();
    await started.promise;

    account.set(cloudAccount("user-a", "euwest"));

    await expect(done).rejects.toMatchObject({ name: "AbortError" });
    preparing.release();
    handle.abort();
    expect(accountEntries("user-a")).toEqual([`queued_${fileId}`]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the client when the session fills in or recases its effective region", async () => {
    await clientStorage.set(ClientStorageKey.REGION, "useast");
    account.set(cloudAccount("user-a"));
    const client = await getFileFnClient();
    let requestSignal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise<Response>(() => {
          requestSignal = init.signal ?? undefined;
        })
    );
    client!.getFile("file-1").catch(() => undefined);
    await vi.waitFor(() => expect(requestSignal).toBeDefined());

    account.set(cloudAccount("user-a", "useast"));
    expect(await getFileFnClient()).toBe(client);
    account.set(cloudAccount("user-a", " UsEast "));
    expect(await getFileFnClient()).toBe(client);

    expect(createdConfigs).toHaveLength(1);
    expect(requestSignal?.aborted).toBe(false);
  });

  it("moves to the stored region when it changes while the session carries none", async () => {
    await clientStorage.set(ClientStorageKey.REGION, "useast");
    account.set(cloudAccount("user-a"));
    const previous = await getFileFnClient();

    await clientStorage.set(ClientStorageKey.REGION, "euwest");
    const next = await getFileFnClient();

    expect(next).not.toBe(previous);
    expect(createdConfigs.map((config) => config.baseUrl)).toEqual([
      "https://account-useast-dev.nucleum.app/files",
      "https://account-euwest-dev.nucleum.app/files"
    ]);
    await expect(previous!.getFile("file-1")).rejects.toMatchObject({
      name: "AbortError"
    });
  });

  it("replays uploads staged before a reload when the account's client is created online", async () => {
    goOffline();
    const fileId = await stageAccountFile("user-a");
    onLine.mockReturnValue(true);
    const { inits, files } = serveUploadSessions();

    bindRecords("user-a", "useast");
    account.set(cloudAccount("user-a", "useast"));
    await getFileFnClient();

    await vi.waitFor(() => expect(accountEntries("user-a")).toEqual([]));
    expect(inits).toEqual([
      "https://account-useast-dev.nucleum.app/files/upload/init"
    ]);
    expect(files).toEqual(new Set([fileId]));
  });

  it("leaves the staged upload untouched on reconnect after sign-out and replays it once on re-sign-in", async () => {
    goOffline();
    const fileId = await stageAccountFile("user-a");
    bindRecords("user-a", "useast");
    account.set(cloudAccount("user-a", "useast"));
    await getFileFnClient();
    const { inits } = serveUploadSessions();

    account.set(signedOut);
    reconnect();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(accountEntries("user-a")).toEqual([`queued_${fileId}`]);

    account.set(cloudAccount("user-a", "useast"));
    await getFileFnClient();

    await vi.waitFor(() => expect(accountEntries("user-a")).toEqual([]));
    expect(inits).toEqual([
      "https://account-useast-dev.nucleum.app/files/upload/init"
    ]);
  });

  it("replays an unsent staged upload once, through the current client only, on reconnect after a region switch", async () => {
    goOffline();
    await stageAccountFile("user-a");
    bindRecords("user-a", "useast");
    account.set(cloudAccount("user-a", "useast"));
    await getFileFnClient();
    bindRecords("user-a", "euwest");
    account.set(cloudAccount("user-a", "euwest"));
    await getFileFnClient();
    const { inits } = serveUploadSessions();

    reconnect();

    await vi.waitFor(() => expect(accountEntries("user-a")).toEqual([]));
    expect(inits).toEqual([
      "https://account-euwest-dev.nucleum.app/files/upload/init"
    ]);
    expect(
      fetchMock.mock.calls.every(([url]) =>
        String(url).startsWith("https://account-euwest-dev.nucleum.app/")
      )
    ).toBe(true);
  });

  it("replays a staged upload in one tab only, however often another tab of the account recreates its client", async () => {
    installWebLocks();
    goOffline();
    await stageAccountFile("user-a");
    bindRecords("user-a", "useast");
    account.set(cloudAccount("user-a", "useast"));
    await getFileFnClient();
    const other = await openTab();
    for (const region of ["euwest", "insouth", "euwest", "insouth"]) {
      other.account.set(cloudAccount("user-a", region));
      await other.getFileFnClient();
    }
    other.account.set(cloudAccount("user-a", "useast"));
    await other.getFileFnClient();
    const { inits, versions } = serveUploadSessions();

    reconnect();

    await vi.waitFor(() => expect(accountEntries("user-a")).toEqual([]));
    expect(inits).toEqual([
      "https://account-useast-dev.nucleum.app/files/upload/init"
    ]);
    expect(versions.size).toBe(1);
  });

  it.each(["useast", "euwest"])(
    "hands the replay off after teardown only to a tab at the first authority (second tab: %s)",
    async (otherRegion) => {
      const passes = installWebLocks();
      goOffline();
      const fileId = await stageAccountFile("user-a");
      bindRecords("user-a", "useast");
      onLine.mockReturnValue(true);
      const hold = holdRequest();
      const { inits, keys, versions, files } = serveUploadSessions(hold.promise);
      account.set(cloudAccount("user-a", "useast"));
      await getFileFnClient();
      await vi.waitFor(() => expect(inits).toHaveLength(1));
      const other = await openTab();
      other.account.set(cloudAccount("user-a", otherRegion));
      await other.getFileFnClient();
      expect(inits).toHaveLength(1);

      account.set(signedOut);

      if (otherRegion === "euwest") {
        const priorPasses = passes.length;
        bindRecords("user-a", "euwest");
        await vi.waitFor(() => expect(passes.length).toBeGreaterThan(priorPasses));
        await passes[priorPasses];
        expect(inits).toEqual([
          "https://account-useast-dev.nucleum.app/files/upload/init"
        ]);
        expect(accountEntries("user-a")).toEqual([`queued_${fileId}`]);
        expect(files.size).toBe(0);
        other.account.set(cloudAccount("user-a", "useast"));
        bindRecords("user-a", "useast");
        await other.getFileFnClient();
      }

      await vi.waitFor(() => expect(inits).toHaveLength(2));
      hold.release();
      await vi.waitFor(() => expect(accountEntries("user-a")).toEqual([]));
      expect(inits).toEqual([
        "https://account-useast-dev.nucleum.app/files/upload/init",
        "https://account-useast-dev.nucleum.app/files/upload/init"
      ]);
      expect(keys).toEqual([`queued_${fileId}:0`, `queued_${fileId}:0`]);
      expect(versions).toEqual(new Set(["session-1"]));
      expect(files).toEqual(new Set([fileId]));
    }
  );

  it("does not hand out a client whose account signed out during creation", async () => {
    account.set(cloudAccount("user-a", "useast"));
    const pending = getFileFnClient();
    account.set(signedOut);

    expect(await pending).toBeNull();
  });
});
