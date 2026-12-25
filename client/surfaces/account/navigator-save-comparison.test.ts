import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writable } from "svelte/store";
import type { NavigatorHistory } from "@nucleum/shell/navigator/navigator-history";

/**
 * Compares what the list of opened pages loses when saving is interrupted. Run it on
 * this version as is, and on the earlier store with NAVIGATOR_COMPARE=dev.
 */
const version = process.env.NAVIGATOR_COMPARE === "dev" ? "dev" : "small";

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

/** The server of all accounts. A record is replaced as a whole, as `kv.set` does. */
const server = {
  records: new Map<string, unknown>(),
  isSilent: false,
  /** Whether requests fail at once, as without a connection. */
  isUnreachable: false,
  /** Time until a request to an unreachable server fails. */
  failsAfter: 0,
  /** Who is signed in, the same in all windows of the device. */
  session: USER as string | null,
  /** Time a request needs in each direction. */
  latency: 50,
  /** Whether requests a closing window already sent still arrive. */
  isCloseDelivered: true,
  requests: [] as string[]
};

let stopWindows: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 25) });
  Object.assign(server, {
    records: new Map(),
    isSilent: false,
    isUnreachable: false,
    failsAfter: 0,
    session: USER,
    latency: 50,
    isCloseDelivered: true,
    requests: []
  });
  localStorage.clear();
  signInOnDevice(USER);
});

afterEach(() => {
  stopWindows.splice(0).forEach((stop) => stop());
  vi.restoreAllMocks();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "visibilityState");
});

/** Signs in as the app does: a session cookie and the stored user. */
function signInOnDevice(user: string) {
  server.session = user;
  localStorage.setItem("userInfo", JSON.stringify({ id: user }));
}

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
    if (server.failsAfter > 0) await travel(server.failsAfter);
    if (server.isUnreachable) throw new Error("offline");
    await travel(server.latency);
    if (isGone && !server.isCloseDelivered) return never();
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
      try {
        await request(`save ${key}`, () => {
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
      signInOnDevice(account);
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

/** Opens one page, more just after its save, and stops just before the next save. */
async function openAtWorstMoment(app: AppWindow) {
  app.open("a:0");
  await wait(1600);
  app.open("a:1");
  await wait(4 * SECOND);
  app.open("a:2");
  await wait(5800);
}

/** Opens one page, and another after a pause, one second ago. */
async function openSlowly(app: AppWindow) {
  app.open("a:0");
  await wait(20 * SECOND);
  app.open("a:1");
  await wait(SECOND);
}

type Interruption = (app: AppWindow, other: AppWindow) => unknown;
/** Seconds of pages lost by an event at the worst moment, and right after a page opened after a pause. */
const events: [
  string,
  Interruption,
  Record<typeof version, [number, number]>
][] = [
  ["hiding the tab", (app) => app.hide(), { dev: [0, 0], small: [0, 0] }],
  ["closing the tab", (app) => app.close(), { dev: [0, 1], small: [9.8, 1] }],
  ["a crash", (app) => app.crash(), { dev: [0, 1], small: [9.8, 1] }],
  ["a sign-out", (app) => void app.signOut(), { dev: [0, 1], small: [0, 0] }],
  [
    "a sign-out, server silent",
    (app) => {
      server.isSilent = true;
      void app.signOut();
    },
    { dev: [0, 1], small: [9.8, 1] }
  ],
  [
    "a sign-out, server unreachable",
    (app) => {
      server.isUnreachable = true;
      void app.signOut();
    },
    { dev: [0, 1], small: [9.8, 1] }
  ],
  [
    "a sign-out in another window",
    (_, other) => void other.signOut(),
    { dev: [0, 1], small: [9.8, 1] }
  ]
];

describe(`the list of opened pages (${version})`, () => {
  for (const [name, happen, expected] of events) {
    it(`loses at most ten seconds with ${name}`, async () => {
      const seconds: number[] = [];
      for (const open of [openAtWorstMoment, openSlowly]) {
        Object.assign(server, {
          records: new Map(),
          isSilent: false,
          isUnreachable: false
        });
        signInOnDevice(USER);
        const app = await openWindow();
        const other = await openWindow();
        await open(app);
        const at = Date.now();
        happen(app, other);
        await wait(MINUTE);
        seconds.push(lost(app, at));
        app.crash();
        other.crash();
      }
      expect(seconds).toEqual(expected[version]);
    });
  }

  it("needs fewer requests for eight pages in 34 seconds", async () => {
    const app = await openWindow();
    server.requests.length = 0;
    for (let page = 0; page < 8; page++) {
      if (page > 0) await wait(4857);
      app.open(`a:${page}`);
    }
    await wait(MINUTE);
    expect(storedIds()).toHaveLength(8);
    expect(saves()).toHaveLength(version === "dev" ? 8 : 5);
    expect(listRequests()).toHaveLength(version === "dev" ? 24 : 10);
  });

  it("is saved as before with offline storage on", async () => {
    const app = await openWindow(USER, "sync");
    server.requests.length = 0;
    for (let page = 0; page < 8; page++) {
      if (page > 0) await wait(4857);
      app.open(`a:${page}`);
    }
    await wait(MINUTE);
    expect(listRequests()).toHaveLength(24);
    app.open("b:0");
    void app.signOut();
    await wait(MINUTE);
    expect(storedIds()).not.toContain("b:0");
  });

  it("is saved again after a failed save", async () => {
    const app = await openWindow();
    server.isUnreachable = true;
    app.open("a:0");
    await wait(5 * SECOND);
    expect(storedIds()).toEqual([]);
    server.isUnreachable = false;
    await wait(10 * SECOND);
    expect(storedIds()).toEqual(["a:0"]);
  });
});

describe.runIf(version === "small")("a save of opened pages", () => {
  it("comes 1.5 seconds after the first page, then every ten seconds", async () => {
    const app = await openWindow();
    app.open("a:0");
    await wait(1400);
    expect(saves()).toHaveLength(0);
    await wait(300);
    expect(storedIds()).toEqual(["a:0"]);
    app.open("a:1");
    await wait(9500);
    expect(saves()).toHaveLength(1);
    await wait(SECOND);
    expect(storedIds()).toEqual(["a:0", "a:1"]);
    await wait(20 * SECOND);
    app.open("a:2");
    await wait(1700);
    expect(saves()).toHaveLength(3);
  });

  it("does not wait ten seconds after one that failed", async () => {
    const app = await openWindow();
    server.isUnreachable = true;
    app.open("a:0");
    await wait(MINUTE);
    server.isUnreachable = false;
    app.open("a:1");
    await wait(2 * SECOND);
    expect(storedIds()).toEqual(["a:0", "a:1"]);
  });

  for (const outage of [105, 125, 185]) {
    it(`does not wait longer than ten seconds after an outage of ${outage} seconds`, async () => {
      const app = await openWindow();
      Object.assign(server, { isUnreachable: true, failsAfter: 20 * SECOND });
      for (let time = 0; time < outage; time += 5) {
        app.open(`a:${time}`);
        await wait(5 * SECOND);
      }
      Object.assign(server, { isUnreachable: false, failsAfter: 0 });
      while (!storedIds().includes("a:0")) await wait(SECOND);
      await wait(SECOND);
      app.open("b:0");
      await wait(10 * SECOND);
      expect(storedIds()).toContain("b:0");
    });
  }

  it("comes within ten seconds when the clock is set back", async () => {
    const app = await openWindow();
    for (let page = 0; page < 8; page++) {
      app.open(`a:${page}`);
      await wait(SECOND);
      if (page === 5) vi.setSystemTime(Date.now() - MINUTE);
      await wait(4 * SECOND);
    }
    await wait(5 * SECOND);
    expect(storedIds()).toHaveLength(8);
  });

  it("that ends late does not stop the newer list of the same person from loading", async () => {
    const app = await openWindow();
    server.latency = 500;
    app.open("a:0");
    void app.signOut();
    await wait(1200);
    server.latency = 6 * SECOND;
    await wait(800);
    server.latency = 100;
    await wait(5200);
    const list = server.records.get(USER + HISTORY) as NavigatorHistory;
    list.entries["b:0"] = { ...list.entries["a:0"] };
    server.latency = 400;
    app.signInAs(USER);
    await wait(MINUTE);
    expect(shownIds(app).sort()).toEqual(["a:0", "b:0"]);
  });

  it("that ends late does not stop the list of the next sign-in from loading", async () => {
    const next = await openWindow(OTHER_USER);
    signInOnDevice(OTHER_USER);
    next.open("c:0");
    await wait(3 * SECOND);
    next.crash();
    signInOnDevice(USER);
    const app = await openWindow();
    server.latency = 500;
    app.open("a:0");
    void app.signOut();
    await wait(1200);
    server.latency = 6 * SECOND;
    await wait(800);
    server.latency = 100;
    await wait(5200);
    server.latency = 400;
    app.signInAs(OTHER_USER);
    await wait(MINUTE);
    expect(shownIds(app)).toEqual(["c:0"]);
  });

  it("holds up a sign-out for at most three seconds", async () => {
    const app = await openWindow();
    app.open("a:0");
    server.isSilent = true;
    void app.signOut();
    await wait(2900);
    expect(server.requests).not.toContain("sign out");
    await wait(200);
    expect(server.requests).toContain("sign out");
  });

  it("also takes pages opened while a sign-out saves", async () => {
    const app = await openWindow();
    app.open("a:0");
    server.latency = 200;
    void app.signOut();
    await wait(500);
    app.open("a:1");
    await wait(MINUTE);
    expect(storedIds()).toEqual(["a:0", "a:1"]);
  });

  it("keeps pages saved in another window", async () => {
    const app = await openWindow();
    const other = await openWindow();
    app.open("a:0");
    await wait(3 * SECOND);
    other.open("b:0");
    await wait(3 * SECOND);
    app.open("a:1");
    await wait(MINUTE);
    expect(storedIds().sort()).toEqual(["a:0", "a:1", "b:0"]);
    expect(shownIds(app).sort()).toEqual(["a:0", "a:1", "b:0"]);
  });

  it("still goes out when the same person signs in again in another window", async () => {
    const app = await openWindow();
    const other = await openWindow();
    app.open("a:0");
    await wait(3 * SECOND);
    app.open("a:1");
    void other.signOut();
    await wait(20 * SECOND);
    signInOnDevice(USER);
    await wait(MINUTE);
    expect(storedIds()).toEqual(["a:0", "a:1"]);
  });

  for (const delay of [0, 5 * SECOND, 30 * SECOND]) {
    it(`that waits during a sign-out and a sign-in ${delay / SECOND} seconds later in a second window`, async () => {
      const app = await openWindow();
      const second = await openWindow();
      app.open("a:0");
      await wait(3 * SECOND);
      app.open("a:1");
      void second.signOut();
      await wait(500 + delay);
      signInOnDevice(OTHER_USER);
      const next = await openWindow(OTHER_USER);
      next.open("c:0");
      app.open("a:2");
      app.hide();
      await wait(5 * MINUTE);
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

  it("goes out when the stored user is damaged or the storage is off", async () => {
    localStorage.setItem("userInfo", "{");
    const app = await openWindow();
    app.open("a:0");
    await wait(2 * SECOND);
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("off", "SecurityError");
    });
    app.open("a:1");
    await wait(MINUTE);
    expect(storedIds()).toEqual(["a:0", "a:1"]);
  });
});
