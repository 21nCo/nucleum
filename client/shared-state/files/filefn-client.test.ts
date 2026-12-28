import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import account from "@nucleum/client/runtime/account/account.store";
import {
  UserDataMode,
  UserSessionType,
  type UserAccount
} from "@nucleum/client/runtime/account/account.type";
import {
  authClient,
  clearStoredCloudAuthState
} from "@nucleum/client/runtime/account/auth";
import { resolveAccountCookiePrefix } from "@nucleum/client/runtime/account/network";
import { clientStorage } from "@nucleum/persistence/client-storage";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import { OPFSStore } from "@filefn/client";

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

const { getFileFnClient } = await import("./filefn-client");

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

type FakeEntry = FakeDirectory | FakeFile;

/** In-memory OPFS directory with the subset of the API the offline queue uses. */
class FakeDirectory {
  readonly kind = "directory";
  readonly entries = new Map<string, FakeEntry>();
  constructor(readonly name: string) {}

  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    let entry = this.entries.get(name);
    if (!entry && options?.create) {
      entry = new FakeDirectory(name);
      this.entries.set(name, entry);
    }
    if (!(entry instanceof FakeDirectory)) {
      throw new DOMException(name, "NotFoundError");
    }
    return entry;
  }

  async getFileHandle(name: string, options?: { create?: boolean }) {
    let entry = this.entries.get(name);
    if (!entry && options?.create) {
      entry = new FakeFile(name);
      this.entries.set(name, entry);
    }
    if (!(entry instanceof FakeFile)) {
      throw new DOMException(name, "NotFoundError");
    }
    return entry;
  }

  async removeEntry(name: string) {
    if (!this.entries.delete(name)) {
      throw new DOMException(name, "NotFoundError");
    }
  }

  async *values() {
    yield* this.entries.values();
  }
}

class FakeFile {
  readonly kind = "file";
  content: string | ArrayBuffer = "";
  writes = 0;
  reads = 0;
  constructor(readonly name: string) {}

  async createWritable() {
    let written: string | ArrayBuffer = "";
    return {
      write: async (data: string | ArrayBuffer) => {
        written = data;
      },
      close: async () => {
        this.content = written;
        this.writes += 1;
      }
    };
  }

  async getFile() {
    this.reads += 1;
    const content = this.content;
    return {
      text: async () =>
        typeof content === "string"
          ? content
          : new TextDecoder().decode(content),
      arrayBuffer: async () =>
        typeof content === "string"
          ? new TextEncoder().encode(content).buffer
          : content
    };
  }
}

let opfsRoot: FakeDirectory;

/** Returns the upload sessions fully staged in an account's offline queue. */
function stagedSessions(userId: string) {
  const queue = opfsRoot.entries.get(`filefn-pending-uploads-${userId}`);
  if (!(queue instanceof FakeDirectory)) return [];
  return [...queue.entries.values()]
    .filter(
      (entry): entry is FakeDirectory =>
        entry instanceof FakeDirectory && entry.entries.has("metadata.json")
    )
    .map((entry) => entry.name);
}

/**
 * Returns the metadata and data files of a staged upload in an account's
 * queue. A replay attempt reads the data file once to send it and once more
 * to settle a failure.
 */
function stagedFiles(userId: string, uploadSessionId: string) {
  const queue = opfsRoot.entries.get(`filefn-pending-uploads-${userId}`);
  const session =
    queue instanceof FakeDirectory ? queue.entries.get(uploadSessionId) : null;
  if (!(session instanceof FakeDirectory)) throw new Error("not staged");
  const metadata = session.entries.get("metadata.json");
  const data = session.entries.get("data.bin");
  if (!(metadata instanceof FakeFile) || !(data instanceof FakeFile)) {
    throw new Error("not staged");
  }
  return { metadata, data };
}

let onLine: ReturnType<typeof vi.spyOn>;

function goOffline() {
  opfsRoot = new FakeDirectory("");
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: { getDirectory: async () => opfsRoot }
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

/**
 * Serves single-part uploads and returns the request URLs of each upload
 * session the account service initialized. Initialization answers once the
 * given gate opens.
 */
function serveUploads(initGate: Promise<void> = Promise.resolve()) {
  const inits: string[] = [];
  let fileId = "";
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/files/upload/init")) {
      inits.push(url);
      fileId = JSON.parse(String(init?.body)).fileId;
      await initGate;
      return jsonResponse({
        uploadSessionId: "server-session",
        totalParts: 1,
        chunkSizeBytes: 5
      });
    }
    if (url.endsWith("/parts/1/sign")) {
      return jsonResponse({ url: "/upload/server-session/parts/1/data" });
    }
    if (url.endsWith("/parts/1/data")) {
      return jsonResponse({ etag: "etag-1", recorded: true });
    }
    if (url.endsWith("/upload/server-session/complete")) {
      return jsonResponse({ fileId });
    }
    return new Response(null, { status: 404 });
  });
  return inits;
}

/** Stages an upload into an account's queue while offline. */
async function stageOffline(userId: string) {
  const client = await getFileFnClient();
  const handle = client!.uploadFile({
    policy: "attachment",
    file: textFile("staged.txt")
  });
  await vi.waitFor(() => expect(stagedSessions(userId)).toHaveLength(1));
  return handle;
}

/**
 * Installs exclusive in-memory Web Locks shared by every tab of a test and
 * returns the number of lock requests still waiting.
 */
function installWebLocks() {
  const tails = new Map<string, Promise<void>>();
  let waiting = 0;
  const request = (
    name: string,
    options: { signal?: AbortSignal },
    callback: () => unknown
  ) => {
    const previous = tails.get(name) ?? Promise.resolve();
    let release!: () => void;
    tails.set(name, new Promise<void>((resolve) => (release = resolve)));
    waiting += 1;
    return new Promise((resolve, reject) => {
      const { signal } = options;
      const onAbort = () => reject(signal?.reason);
      signal?.addEventListener("abort", onAbort, { once: true });
      void previous.then(async () => {
        signal?.removeEventListener("abort", onAbort);
        waiting -= 1;
        if (signal?.aborted) return release();
        try {
          resolve(await callback());
        } catch (error) {
          reject(error);
        } finally {
          release();
        }
      });
    });
  };
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request }
  });
  return () => waiting;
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
 * Serves single-part uploads like the FileFn server: every upload session
 * request opens a new session, and completing a session records one file
 * version. Each initialization answers once the gate opens, or fails when
 * aborted.
 */
function serveUploadSessions(initGate: Promise<void> = Promise.resolve()) {
  const inits: string[] = [];
  const versions = new Set<string>();
  let fileId = "";
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/files/upload/init")) {
      inits.push(url);
      fileId = JSON.parse(String(init?.body)).fileId;
      const session = `session-${inits.length}`;
      await Promise.race([
        initGate,
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason)
          )
        )
      ]);
      return jsonResponse({
        uploadSessionId: session,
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
      versions.add(session);
      return jsonResponse({ fileId });
    }
    return new Response(null, { status: 404 });
  });
  return { inits, versions };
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
  createdConfigs.length = 0;
  fetchMock = vi.fn(async () => jsonResponse({ fileId: "file-1" }));
  vi.stubGlobal("fetch", fetchMock);
  document.cookie = `${csrfCookie}=csrf-token; path=/`;
});

afterEach(async () => {
  account.set(signedOut);
  for (const tab of tabs.splice(0)) tab.account.set(signedOut);
  Reflect.deleteProperty(navigator, "locks");
  document.cookie = `${csrfCookie}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  await clientStorage.remove(ClientStorageKey.REGION);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "storage");
});

describe("FileFn client runtime", () => {
  it("creates one client per account on the regional authority with the AuthFn cookie and CSRF transport", async () => {
    account.set(cloudAccount("user-a", "useast"));

    const client = await getFileFnClient();
    expect(client).not.toBeNull();
    expect(await getFileFnClient()).toBe(client);
    expect(createdConfigs).toHaveLength(1);
    expect(createdConfigs[0]).toMatchObject({
      baseUrl: "https://account-useast-dev.nucleum.app/files",
      credentials: "include",
      offline: { enabled: true, opfsDir: "filefn-pending-uploads-user-a" }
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
    const auth = await authClient();
    await auth.getSession();
    await auth.getSession();
    expect(sessionRequests).toHaveLength(1);

    await expect((await getFileFnClient())!.getFile("file-1")).rejects.toMatchObject({ status });
    await auth.getSession();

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
      offline: { enabled: true, opfsDir: "filefn-pending-uploads-user-a" }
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

  it("gives the next signed-in account its own client and offline queue", async () => {
    account.set(cloudAccount("user-a", "useast"));
    const first = await getFileFnClient();
    account.set(signedOut);
    account.set(cloudAccount("user-b", "useast"));

    const second = await getFileFnClient();
    expect(second).not.toBe(first);
    expect(createdConfigs.map((config) => config.offline.opfsDir)).toEqual([
      "filefn-pending-uploads-user-a",
      "filefn-pending-uploads-user-b"
    ]);
  });

  it("fences every method of a torn-down client that used its offline queue and keeps the staged upload for the account", async () => {
    goOffline();
    account.set(cloudAccount("user-a", "useast"));
    const client = await getFileFnClient();
    const staged = client!.uploadFile({
      policy: "attachment",
      file: textFile("staged.txt")
    });
    await vi.waitFor(() => expect(stagedSessions("user-a")).toHaveLength(1));
    const done = staged.done();

    account.set(signedOut);

    await expect(done).rejects.toMatchObject({ name: "AbortError" });
    staged.abort();
    const late = client!.uploadFile({
      policy: "attachment",
      file: textFile("late.txt")
    });
    await expect(late.done()).rejects.toMatchObject({ name: "AbortError" });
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
    expect(stagedSessions("user-a")).toEqual([staged.uploadSessionId]);
    expect(fetchMock).not.toHaveBeenCalled();

    account.set(cloudAccount("user-a", "useast"));
    const next = await getFileFnClient();
    await expect(
      next!.getPendingLocalDescriptor(staged.fileId)
    ).resolves.toMatchObject({
      fileId: staged.fileId,
      uploadSessionId: staged.uploadSessionId,
      state: "pending-local"
    });
  });

  it("settles done() with an AbortError when the client is torn down during offline staging", async () => {
    goOffline();
    account.set(cloudAccount("user-a", "useast"));
    const client = await getFileFnClient();
    let releaseStaging!: () => void;
    const stagingHeld = new Promise<void>((resolve) => {
      releaseStaging = resolve;
    });
    let stagingStarted = false;
    const handle = client!.uploadFile({
      policy: "attachment",
      file: textFile("staging.txt"),
      preprocessors: [
        {
          name: "hold-staging",
          matches: async () => {
            stagingStarted = true;
            await stagingHeld;
            return false;
          },
          process: async (context) => ({ file: context.file })
        }
      ]
    });
    const done = handle.done();
    await vi.waitFor(() => expect(stagingStarted).toBe(true));

    account.set(cloudAccount("user-a", "euwest"));

    await expect(done).rejects.toMatchObject({ name: "AbortError" });
    releaseStaging();
    await vi.waitFor(() =>
      expect(stagedSessions("user-a")).toEqual([handle.uploadSessionId])
    );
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
    onLine.mockReturnValue(true);
    const inits = serveUploads();
    await new OPFSStore({
      rootDir: "filefn-pending-uploads-user-a"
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

    account.set(cloudAccount("user-a", "useast"));
    await getFileFnClient();

    await vi.waitFor(() => expect(stagedSessions("user-a")).toEqual([]));
    expect(inits).toEqual([
      "https://account-useast-dev.nucleum.app/files/upload/init"
    ]);
  });

  it("leaves the staged upload untouched on reconnect after sign-out and replays it once on re-sign-in", async () => {
    goOffline();
    account.set(cloudAccount("user-a", "useast"));
    const staged = await stageOffline("user-a");
    const { metadata, data } = stagedFiles("user-a", staged.uploadSessionId);
    const stagedContent = metadata.content;
    const inits = serveUploads();

    account.set(signedOut);
    reconnect();
    await vi.waitFor(() => expect(data.reads).toBe(2));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(stagedSessions("user-a")).toEqual([staged.uploadSessionId]);
    expect(metadata.content).toBe(stagedContent);
    expect(JSON.parse(String(metadata.content)).retryCount).toBe(0);

    account.set(cloudAccount("user-a", "useast"));
    await getFileFnClient();

    await vi.waitFor(() => expect(stagedSessions("user-a")).toEqual([]));
    expect(inits).toEqual([
      "https://account-useast-dev.nucleum.app/files/upload/init"
    ]);
    expect(metadata.writes).toBe(1);
  });

  it("replays a staged upload once, through the current client only, on reconnect after a region switch", async () => {
    goOffline();
    account.set(cloudAccount("user-a", "useast"));
    const staged = await stageOffline("user-a");
    const { metadata, data } = stagedFiles("user-a", staged.uploadSessionId);
    account.set(cloudAccount("user-a", "euwest"));
    await getFileFnClient();
    let openInitGate!: () => void;
    const inits = serveUploads(
      new Promise<void>((resolve) => {
        openInitGate = resolve;
      })
    );

    reconnect();
    await vi.waitFor(() => expect(inits).toHaveLength(1));
    await vi.waitFor(() => expect(data.reads).toBe(3));
    expect(JSON.parse(String(metadata.content)).retryCount).toBe(0);
    openInitGate();

    await vi.waitFor(() => expect(stagedSessions("user-a")).toEqual([]));
    expect(inits).toEqual([
      "https://account-euwest-dev.nucleum.app/files/upload/init"
    ]);
    expect(
      fetchMock.mock.calls.every(([url]) =>
        String(url).startsWith("https://account-euwest-dev.nucleum.app/")
      )
    ).toBe(true);
    expect(metadata.writes).toBe(1);
    expect(JSON.parse(String(metadata.content)).retryCount).toBe(0);
  });

  it("replays a staged upload in one tab only, however often another tab of the account recreates its client", async () => {
    installWebLocks();
    goOffline();
    account.set(cloudAccount("user-a", "useast"));
    const staged = await stageOffline("user-a");
    const { metadata, data } = stagedFiles("user-a", staged.uploadSessionId);
    const other = await openTab();
    for (const region of ["euwest", "insouth", "euwest", "insouth"]) {
      other.account.set(cloudAccount("user-a", region));
      await other.getFileFnClient();
    }
    const { inits, versions } = serveUploadSessions();

    reconnect();

    await vi.waitFor(() => expect(stagedSessions("user-a")).toEqual([]));
    expect(inits).toEqual([
      "https://account-useast-dev.nucleum.app/files/upload/init"
    ]);
    expect(versions.size).toBe(1);
    expect(data.reads).toBe(1);
    expect(metadata.writes).toBe(1);
  });

  it("hands the replay to the account's other tab when the replaying client is torn down mid-upload", async () => {
    const waitingLocks = installWebLocks();
    goOffline();
    onLine.mockReturnValue(true);
    await stageBeforeReload("user-a");
    const { metadata } = stagedFiles("user-a", "offline_reloaded");
    let openInitGate!: () => void;
    const { inits, versions } = serveUploadSessions(
      new Promise<void>((resolve) => {
        openInitGate = resolve;
      })
    );
    account.set(cloudAccount("user-a", "useast"));
    await getFileFnClient();
    await vi.waitFor(() => expect(inits).toHaveLength(1));
    const other = await openTab();
    other.account.set(cloudAccount("user-a", "euwest"));
    await other.getFileFnClient();
    await vi.waitFor(() => expect(waitingLocks()).toBe(1));
    expect(inits).toHaveLength(1);

    account.set(signedOut);

    await vi.waitFor(() => expect(inits).toHaveLength(2));
    expect(JSON.parse(String(metadata.content)).retryCount).toBe(0);
    openInitGate();
    await vi.waitFor(() => expect(stagedSessions("user-a")).toEqual([]));
    expect(inits).toEqual([
      "https://account-useast-dev.nucleum.app/files/upload/init",
      "https://account-euwest-dev.nucleum.app/files/upload/init"
    ]);
    expect(versions).toEqual(new Set(["session-2"]));
    expect(metadata.writes).toBe(1);
  });

  it("does not hand out a client whose account signed out during creation", async () => {
    account.set(cloudAccount("user-a", "useast"));
    const pending = getFileFnClient();
    account.set(signedOut);

    expect(await pending).toBeNull();
  });
});
