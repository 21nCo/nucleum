import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import type { NavigatorHistory } from "@nucleum/shell/navigator/navigator-history";

const HISTORY = "navigatorHistory";
const USER = "user:1";
const OTHER_USER = "user:2";
const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Browsers give up on a request without an answer after about five minutes. */
const REQUEST_TIMEOUT = 5 * MINUTE;

type Listener = (event: Event) => void;
type AppWindow = Awaited<ReturnType<typeof openWindow>>;

const never = <T>() => new Promise<T>(() => undefined);
/** Time a request travels, on the fake clock. */
const travel = (ms: number) =>
  new Promise<void>((done) => setTimeout(done, ms));
const realTurn = setImmediate;
/** Moves the clock on, second by second, and lets modules the app loads on demand arrive. */
async function wait(ms: number) {
  for (let left = ms; left > 0; left -= SECOND) {
    await vi.advanceTimersByTimeAsync(Math.min(left, SECOND));
    await new Promise<void>((done) => realTurn(() => done()));
  }
}

/** The server of all accounts. A save replaces the whole record and has to carry the signed-in account. */
const server = {
  records: new Map<string, unknown>(),
  isSilent: false,
  /** Whether requests fail at once, as without a connection. */
  isUnreachable: false,
  /** Who is signed in, the same in all windows of the device. */
  session: USER as string | null,
  /** Time a request needs in each direction. */
  latency: 50,
  requests: [] as string[]
};

let stopWindows: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 25) });
  Object.assign(server, {
    records: new Map(),
    isSilent: false,
    isUnreachable: false,
    session: USER,
    latency: 50,
    requests: []
  });
});

afterEach(() => {
  stopWindows.splice(0).forEach((stop) => stop());
  vi.restoreAllMocks();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "visibilityState");
});

/**
 * Opens the app as one window: its own stores, listeners and connection. A
 * window that signs out has to be opened last, as modules are loaded for it.
 */
async function openWindow(user = USER, mode = "sync-direct") {
  const listeners: Record<string, Set<Listener>> = {};
  let isGone = false;
  /** Ends the window. Its timers still run here, but no longer reach the server. */
  function stop() {
    isGone = true;
  }
  stopWindows.push(stop);

  async function request<T>(name: string, answer: () => T): Promise<T> {
    if (isGone) {
      stop();
      return never();
    }
    server.requests.push(name);
    if (server.isUnreachable) throw new Error("offline");
    await travel(server.latency);
    if (server.isSilent) {
      await travel(REQUEST_TIMEOUT);
      if (isGone) return never();
      throw new Error("timeout");
    }
    const isRejected = server.session === null;
    const result = isRejected ? undefined : structuredClone(answer());
    await travel(server.latency);
    if (isGone) return never();
    if (isRejected) throw new Error("401");
    return result as T;
  }
  const read = (key: string) =>
    request(
      `read ${key}`,
      () => server.records.get(server.session + key) ?? null
    );
  const restarts = new Set<() => void>();
  const reloads = new Map<string, () => void>();
  const kv = {
    get: read,
    set: async (key: string, value: unknown) => {
      const sent = structuredClone(value);
      const account = get(runtime)?.namespace;
      try {
        await request(`save ${key}`, () => {
          if (server.session !== account)
            throw Object.assign(new Error("403"), { code: "ACCOUNT_MISMATCH" });
          server.records.set(server.session + key, sent);
          return true;
        });
      } catch (error) {
        return { ok: false, error };
      }
      setTimeout(() => reloads.get(key)?.(), 16);
      return { ok: true };
    },
    /** Reads the record for its first follower and again after each save while followed. */
    signal: (key: string, options: { defaultValue: unknown }) => {
      const followers = new Set<(value: unknown) => void>();
      let current = options.defaultValue;
      let isLoading = false;
      let isLoaded = false;
      const load = () => {
        if (followers.size === 0) return;
        isLoading = !isLoaded;
        void read(key).then(
          (value) => {
            isLoading = false;
            isLoaded = true;
            current = value ?? options.defaultValue;
            followers.forEach((follow) => follow(current));
          },
          () => undefined
        );
      };
      reloads.set(key, load);
      restarts.add(() => {
        isLoaded = false;
        current = options.defaultValue;
        followers.forEach((follow) => follow(current));
        load();
      });
      return {
        get: () => current,
        get loading() {
          return isLoading;
        },
        subscribe(follow: (value: unknown) => void) {
          followers.add(follow);
          follow(current);
          if (!isLoaded) load();
          return () => void followers.delete(follow);
        }
      };
    }
  };
  const runtime = writable<{ namespace: string; mode: string } | null>({
    namespace: user,
    mode
  });

  vi.resetModules();
  const stub = (path: string, value: () => object) => vi.doMock(path, value);
  stub("@nucleum/datafn/datafn.store", () => ({
    datafn: { kv },
    datafnRuntime: runtime,
    destroyNucleumDatafn: async () => runtime.set(null)
  }));
  stub("@nucleum/client/runtime/logging/logger", () => ({
    logger: { log() {}, error() {}, warn() {}, info() {} }
  }));
  stub("@nucleum/shell/navigation/navigation", () => ({ navigation: {} }));
  stub("@nucleum/client/runtime/navigation/navigation-request", () => ({
    goto() {}
  }));
  stub("@nucleum/client/runtime/account/account.store", () => ({
    default: { update() {}, set() {}, get() {} }
  }));
  stub("@nucleum/datafn/datafnE2ee.store", () => ({
    clearCachedDatafnE2eeState: async () => undefined
  }));
  stub("@nucleum/client/runtime/account/auth", () => ({
    authClient: async () => ({
      signOut: () => request("sign out", () => (server.session = null))
    })
  }));
  stub("@nucleum/client/runtime/connectivity", () => ({}));
  stub("@nucleum/client/runtime/account/legacy-account-transport", () => ({}));
  stub("@nucleum/client/runtime/account/subscription-transport", () => ({}));
  stub("@nucleum/surfaces/account/account-upload-replay", () => ({
    stopUploadReplayForSession: async () => undefined,
    reopenSessionLifetime() {}
  }));

  const capture = (type: string, listener: unknown) => {
    (listeners[type] ??= new Set()).add(listener as Listener);
  };
  const spies = [
    vi.spyOn(window, "addEventListener").mockImplementation(capture),
    vi.spyOn(document, "addEventListener").mockImplementation(capture)
  ];
  const { navigatorHistory } =
    await import("@nucleum/shell/navigator/navigator-history.store");
  const { accountSession } =
    await import("@nucleum/surfaces/account/account-session");
  await import("@nucleum/client/runtime/account/auth");
  navigatorHistory.get();
  spies.forEach((spy) => spy.mockRestore());
  await wait(SECOND);

  const opened: { id: string; at: number }[] = [];
  const send = (type: string) =>
    listeners[type]?.forEach((listener) => listener(new Event(type)));
  const show = (state: "hidden" | "visible") => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: state
    });
    send("visibilitychange");
  };
  return {
    opened,
    navigatorHistory,
    open(id: string) {
      opened.push({ id, at: Date.now() });
      navigatorHistory.recordResource(id);
    },
    hide: () => show("hidden"),
    show: () => show("visible"),
    /** The browser discards the window or it crashes: no event is sent. */
    crash: stop,
    /** The person closes the window: `pagehide`, then hidden, then it is gone. */
    close() {
      send("pagehide");
      show("hidden");
      stop();
    },
    signOut: () => accountSession.signOut({ isPreventRedirect: true }),
    signInAs(account: string) {
      server.session = account;
      restarts.forEach((restart) => restart());
      runtime.set({ namespace: account, mode: "sync-direct" });
    }
  };
}

/** Ids in the stored list of a user. */
const storedIds = (user = USER) =>
  Object.keys(
    (server.records.get(user + HISTORY) as NavigatorHistory | undefined)
      ?.entries ?? {}
  );
const shownIds = (app: AppWindow) =>
  Object.keys(app.navigatorHistory.get().entries);
const listRequests = () =>
  server.requests.filter((name) => name.includes(HISTORY));
const saves = () => listRequests().filter((name) => name.startsWith("save"));

/** Seconds between the oldest page missing on the server and `at`, or 0. */
function lost(app: AppWindow, at: number) {
  const saved = storedIds();
  const oldest = app.opened.find((item) => !saved.includes(item.id));
  return oldest ? Math.round((at - oldest.at) / 100) / 10 : 0;
}

/** Opens one page, and another after a pause, just before that one would be saved. */
async function openPages(app: AppWindow) {
  app.open("a:0");
  await wait(20 * SECOND);
  app.open("a:1");
  await wait(1400);
}

type Interruption = (app: AppWindow, other: AppWindow) => unknown;
/** Seconds of pages lost by an event just before a save. */
const events: [string, Interruption, number][] = [
  ["hiding the tab", (app) => app.hide(), 0],
  ["closing the tab", (app) => app.close(), 1.4],
  ["a crash", (app) => app.crash(), 1.4],
  ["a sign-out", (app) => void app.signOut(), 1.4],
  [
    "a sign-out, server silent",
    (app) => {
      server.isSilent = true;
      void app.signOut();
    },
    1.4
  ],
  [
    "a sign-out, server unreachable",
    (app) => {
      server.isUnreachable = true;
      void app.signOut();
    },
    1.4
  ],
  ["a sign-out in another window", (_, other) => void other.signOut(), 1.4]
];

describe("a save of opened pages", () => {
  for (const [name, happen, seconds] of events) {
    it(`loses ${seconds} seconds with ${name}`, async () => {
      const app = await openWindow();
      const other = await openWindow();
      await openPages(app);
      const at = Date.now();
      happen(app, other);
      await wait(MINUTE);
      expect(lost(app, at)).toBe(seconds);
    });
  }

  for (const [mode, pause, reads] of [
    ["sync-direct", 4900, 8],
    ["sync-direct", 2500, 8],
    ["sync", 4900, 16]
  ] as const) {
    it(`needs ${reads} reads for eight pages ${pause} ms apart, stored as ${mode}`, async () => {
      const app = await openWindow(USER, mode);
      server.requests.length = 0;
      for (let page = 0; page < 8; page++) {
        app.open(`a:${page}`);
        await wait(pause);
      }
      await wait(MINUTE);
      expect(storedIds()).toHaveLength(8);
      expect(shownIds(app)).toHaveLength(8);
      expect(saves()).toHaveLength(8);
      expect(listRequests()).toHaveLength(8 + reads);
    });
  }

  it("that failed is tried again, on top of the list read again", async () => {
    const app = await openWindow();
    const other = await openWindow();
    app.open("a:0");
    await wait(3 * SECOND);
    app.open("a:1");
    await wait(1550);
    server.isUnreachable = true;
    await wait(100);
    server.isUnreachable = false;
    expect(saves()).toHaveLength(2);
    expect(storedIds()).toEqual(["a:0"]);
    other.navigatorHistory.recordResource("b:0");
    other.hide();
    await wait(SECOND);
    expect(storedIds()).toEqual(["a:0", "b:0"]);
    await wait(10 * SECOND);
    expect(storedIds().sort()).toEqual(["a:0", "a:1", "b:0"]);
    expect(shownIds(app).sort()).toEqual(["a:0", "a:1", "b:0"]);
  });

  it("reads the list again when another window changed it", async () => {
    const app = await openWindow();
    const other = await openWindow();
    app.open("a:0");
    await wait(3 * SECOND);
    other.open("b:0");
    await wait(3 * SECOND);
    server.requests.length = 0;
    app.open("a:1");
    await wait(MINUTE);
    expect(listRequests()[0]).toBe(`read ${HISTORY}`);
    expect(storedIds().sort()).toEqual(["a:0", "a:1", "b:0"]);
    expect(shownIds(app).sort()).toEqual(["a:0", "a:1", "b:0"]);
  });

  /** Signs out during a save, and calls `signIn` just before that save ends. */
  async function signInDuringSave(app: AppWindow, signIn: () => void) {
    server.latency = 500;
    app.open("a:0");
    await wait(2700);
    server.latency = 6 * SECOND;
    await wait(400);
    server.latency = 100;
    void app.signOut();
    await wait(5600);
    server.latency = 400;
    signIn();
    await wait(MINUTE);
  }

  it("that ends late does not stop the newer list of the same person from loading", async () => {
    const app = await openWindow();
    await signInDuringSave(app, () => {
      const list = server.records.get(USER + HISTORY) as NavigatorHistory;
      list.entries["b:0"] = { ...list.entries["a:0"] };
      app.signInAs(USER);
    });
    expect(shownIds(app).sort()).toEqual(["a:0", "b:0"]);
  });

  it("that ends late does not stop the list of the next sign-in from loading", async () => {
    server.session = OTHER_USER;
    const next = await openWindow(OTHER_USER);
    next.open("c:0");
    await wait(3 * SECOND);
    next.crash();
    server.session = USER;
    const app = await openWindow();
    await signInDuringSave(app, () => app.signInAs(OTHER_USER));
    expect(shownIds(app)).toEqual(["c:0"]);
  });

  it("still goes out when the same person signs in again in another window", async () => {
    const app = await openWindow();
    const other = await openWindow();
    app.open("a:0");
    await wait(3 * SECOND);
    app.open("a:1");
    void other.signOut();
    await wait(20 * SECOND);
    server.session = USER;
    await wait(MINUTE);
    expect(storedIds()).toEqual(["a:0", "a:1"]);
  });

  for (const delay of [0, 5, 30]) {
    it(`that waits during a sign-out and a sign-in ${delay} seconds later in a second window`, async () => {
      const app = await openWindow();
      const second = await openWindow();
      app.open("a:0");
      await wait(3 * SECOND);
      app.open("a:1");
      void second.signOut();
      await wait(500 + delay * SECOND);
      server.session = OTHER_USER;
      const next = await openWindow(OTHER_USER);
      next.open("c:0");
      app.open("a:2");
      app.hide();
      await wait(5 * MINUTE);
      expect(storedIds(USER)).toEqual(["a:0"]);
      expect(storedIds(OTHER_USER)).toEqual(["c:0"]);
      expect(shownIds(next)).toEqual(["c:0"]);
    });
  }

  it("starts with an empty list after a new sign-in in the same window", async () => {
    const app = await openWindow();
    app.open("a:0");
    await wait(3 * SECOND);
    app.open("a:1");
    server.isUnreachable = true;
    await app.signOut();
    server.isUnreachable = false;
    app.signInAs(OTHER_USER);
    expect(shownIds(app)).toEqual([]);
    app.open("c:0");
    await wait(MINUTE);
    expect(shownIds(app)).toEqual(["c:0"]);
    expect(storedIds(OTHER_USER)).toEqual(["c:0"]);
  });
});
