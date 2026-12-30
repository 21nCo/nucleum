import { describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import type { DatafnSignal } from "@datafn/client";
import { datafn } from "@nucleum/datafn/datafn.store";
import { signalWhileVisible, untilVisible } from "./visible-signal";

vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: { subscribeClient: vi.fn() }
}));

type Listener = Parameters<typeof datafn.subscribe>[0];
type ClientListener = Parameters<typeof datafn.subscribeClient>[0];

/** A signal whose value, state and readers the test controls. */
function createSource(initial?: string) {
  const readers = new Set<(value: string) => void>();
  const state = {
    value: initial as string,
    loading: initial === undefined,
    refreshing: false,
    error: null as DatafnSignal<string>["error"],
    nextCursor: null
  };
  /** The signals that got a reader, in that order. */
  const followed: DatafnSignal<string>[] = [];
  return {
    readers,
    state,
    followed,
    emit(value: string, patch: Partial<typeof state> = {}) {
      Object.assign(state, { loading: false, refreshing: false }, patch, {
        value
      });
      readers.forEach((reader) => reader(value));
    },
    /** A new signal each time, as DataFn makes once it disposed the last one. */
    createSignal() {
      const signal = {
        get: () => state.value,
        subscribe(reader: (value: string) => void) {
          followed.push(signal);
          readers.add(reader);
          if (state.value !== undefined) reader(state.value);
          return () => void readers.delete(reader);
        },
        get loading() {
          return state.loading;
        },
        get refreshing() {
          return state.refreshing;
        },
        get error() {
          return state.error;
        },
        get nextCursor() {
          return state.nextCursor;
        },
        dispose: () => readers.clear()
      } as DatafnSignal<string>;
      return signal;
    }
  };
}

/** Waits until DataFn has handled the changes made so far, and a view follows. */
function nextFrame() {
  return new Promise<void>((resolve) =>
    requestAnimationFrame(() => setTimeout(() => setTimeout(resolve)))
  );
}

/** Follows a source through `signalWhileVisible` and records what it shows. */
function follow(initial?: string, isVisibleFirst = true) {
  let switchTo: ClientListener = () => {};
  const stopEvents = vi.fn();
  /** A client with its own events. */
  const createClient = () => {
    const listeners = new Set<Listener>();
    const client = {
      subscribe: (listener: Listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
          stopEvents();
        };
      }
    } as unknown as Parameters<ClientListener>[0];
    return { client, listeners };
  };
  let current = createClient();
  vi.mocked(datafn.subscribeClient).mockImplementation(
    (listener: ClientListener) => {
      switchTo = listener;
      listener(current.client);
      return () => {};
    }
  );
  const source = createSource(initial);
  const createSignal = vi.fn(source.createSignal);
  const isVisible = writable(isVisibleFirst);
  const isCatchingUp = writable(false);
  const shown: string[] = [];
  const signal = signalWhileVisible(createSignal, {
    isVisible,
    resources: ["node", "file"],
    isCatchingUp
  });
  const stop = signal.subscribe((value) => shown.push(value));
  return {
    source,
    createSignal,
    isVisible,
    isCatchingUp,
    shown,
    signal,
    stop,
    stopEvents,
    change: (event: object) =>
      current.listeners.forEach((listener) =>
        listener(event as Parameters<Listener>[0])
      ),
    /** Switches to a new client and returns the listeners left on the last one. */
    switchClient: () => {
      const { listeners } = current;
      current = createClient();
      switchTo(current.client);
      return listeners;
    }
  };
}

const nodeSaved = { type: "mutation_applied", resource: "node" };

describe("signalWhileVisible", () => {
  it("passes every value on while visible", () => {
    const view = follow("a");
    view.change(nodeSaved);
    view.source.emit("b");
    expect(view.shown).toEqual(["a", "b"]);
  });

  it.each([
    ["a save", nodeSaved],
    ["a related save", { type: "mutation_applied", resource: "file" }],
    ["a pull", { type: "sync_applied", context: { resources: ["node"] } }],
    [
      "a new copy",
      { type: "sync_applied", context: { reclonedResources: ["node"] } }
    ]
  ])("lets go on %s while hidden and follows again on return", async (_, event) => {
    const view = follow("a");
    view.isVisible.set(false);
    expect(view.source.readers.size).toBe(1);
    view.change(event);
    expect(view.source.readers.size).toBe(0);
    const created = view.createSignal.mock.calls.length;
    view.isVisible.set(true);
    await nextFrame();
    expect(view.source.readers.size).toBe(1);
    expect(view.createSignal).toHaveBeenCalledTimes(created + 1);
    expect(view.source.followed.at(-1)).toBe(
      view.createSignal.mock.results.at(-1)?.value
    );
    view.source.emit("b");
    expect(view.shown).toEqual(["a", "b"]);
  });

  it("keeps following while hidden when other resources change", () => {
    const view = follow("a");
    view.isVisible.set(false);
    view.change({ type: "mutation_applied", resource: "task" });
    view.change({ type: "sync_applied" });
    expect(view.source.readers.size).toBe(1);
    view.isVisible.set(true);
    expect(view.shown).toEqual(["a"]);
  });

  it("shows a value that arrived while hidden once it is visible", () => {
    const view = follow("a");
    view.isVisible.set(false);
    view.source.emit("b");
    expect(view.shown).toEqual(["a"]);
    expect(view.signal.get()).toBe("a");
    view.isVisible.set(true);
    expect(view.shown).toEqual(["a", "b"]);
  });

  it("lets go during the first read and shows its value on return", async () => {
    const view = follow();
    view.isVisible.set(false);
    view.change(nodeSaved);
    expect(view.source.readers.size).toBe(0);
    view.source.emit("a");
    expect(view.shown).toEqual([]);
    view.isVisible.set(true);
    await nextFrame();
    expect(view.shown).toEqual(["a"]);
  });

  it("stays loading on return while the first read still runs", async () => {
    const view = follow();
    view.isVisible.set(false);
    view.change(nodeSaved);
    view.isVisible.set(true);
    await nextFrame();
    expect(view.signal.loading).toBe(true);
    view.source.emit("a");
    expect(view.signal.loading).toBe(false);
    expect(view.shown).toEqual(["a"]);
  });

  it("drops the previous result while a hidden view is still subscribed", () => {
    const view = follow("previous");
    view.isVisible.set(false);
    view.source.emit(undefined as unknown as string, { loading: true });

    expect(view.signal.get()).toBeUndefined();
    expect(view.signal.loading).toBe(true);
    expect(view.shown).toEqual(["previous", undefined]);

    view.source.emit("current");
    expect(view.shown.at(-1)).toBe("current");
    view.stop();
  });

  it("shows a first read that ends while hidden and unchanged", () => {
    const view = follow();
    view.isVisible.set(false);
    view.source.emit("a");
    expect(view.shown).toEqual(["a"]);
  });

  it("follows again only after changes made just before and after return", async () => {
    const view = follow("a");
    view.isVisible.set(false);
    view.change(nodeSaved);
    view.isVisible.set(true);
    expect(view.source.readers.size).toBe(0);
    view.change(nodeSaved);
    expect(view.source.readers.size).toBe(0);
    await nextFrame();
    expect(view.source.readers.size).toBe(1);
  });

  it("follows again although changes keep coming", async () => {
    const view = follow("a");
    view.isVisible.set(false);
    view.change(nodeSaved);
    view.isVisible.set(true);
    const saving = setInterval(() => view.change(nodeSaved), 1);
    try {
      await vi.waitFor(() => expect(view.source.readers.size).toBe(1), {
        timeout: 3_000
      });
    } finally {
      clearInterval(saving);
    }
  });

  it("does not follow when it gets hidden again right after its return", async () => {
    const view = follow("a");
    view.isVisible.set(false);
    view.change(nodeSaved);
    view.isVisible.set(true);
    view.isVisible.set(false);
    await nextFrame();
    expect(view.source.readers.size).toBe(0);
    view.isVisible.set(true);
    await nextFrame();
    expect(view.source.readers.size).toBe(1);
  });

  it("reports the read on return as catching up, not as refreshing", async () => {
    const view = follow("a");
    view.isVisible.set(false);
    view.change(nodeSaved);
    view.isVisible.set(true);
    view.source.state.refreshing = true;
    await nextFrame();
    expect(get(view.isCatchingUp)).toBe(true);
    expect(view.signal.refreshing).toBe(false);
    expect(view.signal.loading).toBe(false);
    view.source.emit("b", { refreshing: true });
    expect(get(view.isCatchingUp)).toBe(true);
    view.source.emit("b");
    expect(get(view.isCatchingUp)).toBe(false);
    expect(view.shown).toEqual(["a", "b"]);
  });

  it("reports the end of a refresh that ran when it got hidden", async () => {
    const view = follow("a");
    view.source.emit("b", { refreshing: true });
    view.isVisible.set(false);
    view.change(nodeSaved);
    view.isVisible.set(true);
    await nextFrame();
    view.source.emit("b");
    expect(view.shown).toEqual(["a", "b", "b"]);
    expect(view.signal.refreshing).toBe(false);
  });

  it("reports a read on return that failed", async () => {
    const view = follow("a");
    const error = { code: "INTERNAL", message: "Failed" };
    view.isVisible.set(false);
    view.change(nodeSaved);
    view.isVisible.set(true);
    view.source.state.refreshing = true;
    await nextFrame();
    view.source.emit("a", { error } as object);
    expect(view.shown).toEqual(["a", "a"]);
    expect(view.signal.error).toEqual(error);
    expect(get(view.isCatchingUp)).toBe(false);
  });

  it("lets go when it gets hidden before a change was read", async () => {
    const view = follow("a");
    view.change(nodeSaved);
    view.isVisible.set(false);
    expect(view.source.readers.size).toBe(0);
    view.isVisible.set(true);
    await nextFrame();
    expect(view.source.readers.size).toBe(1);
  });

  it("lets go when a change still waits for the read in flight", async () => {
    const view = follow("a");
    view.source.state.refreshing = true;
    view.change(nodeSaved);
    await nextFrame();
    view.isVisible.set(false);
    expect(view.source.readers.size).toBe(0);
  });

  it("keeps following when the change was read before it got hidden", async () => {
    const view = follow("a");
    view.change(nodeSaved);
    await nextFrame();
    view.source.emit("b");
    await nextFrame();
    view.isVisible.set(false);
    expect(view.source.readers.size).toBe(1);
  });

  it("hears of changes after a client switch", () => {
    const view = follow("a");
    view.isVisible.set(false);
    expect(view.switchClient().size).toBe(0);
    expect(view.source.readers.size).toBe(1);
    view.change(nodeSaved);
    expect(view.source.readers.size).toBe(0);
  });

  it("creates its source only once it is visible", async () => {
    const view = follow(undefined, false);
    view.change(nodeSaved);
    await nextFrame();
    expect(view.createSignal).not.toHaveBeenCalled();
    expect(view.signal.loading).toBe(true);
    view.isVisible.set(true);
    await nextFrame();
    view.source.emit("a");
    expect(view.shown).toEqual(["a"]);
    expect(view.signal.loading).toBe(false);
    expect(get(view.isCatchingUp)).toBe(false);
  });

  it("ends a catch-up that failed without a report, and retries it", async () => {
    const view = follow("a");
    view.isVisible.set(false);
    view.change(nodeSaved);
    view.isVisible.set(true);
    view.source.state.refreshing = true;
    await nextFrame();
    const error = { code: "INTERNAL", message: "Failed" };
    Object.assign(view.source.state, { refreshing: false, error });
    await vi.waitFor(() => expect(get(view.isCatchingUp)).toBe(false));
    expect(view.signal.get()).toBe("a");
    expect(view.shown).toEqual(["a", "a"]);
    view.isVisible.set(false);
    expect(view.source.readers.size).toBe(0);
    view.isVisible.set(true);
    await nextFrame();
    expect(view.source.readers.size).toBe(1);
  });

  it("ends the catch-up when it is stopped", async () => {
    const view = follow("a");
    view.isVisible.set(false);
    view.change(nodeSaved);
    view.isVisible.set(true);
    expect(get(view.isCatchingUp)).toBe(true);
    view.stop();
    await nextFrame();
    expect(get(view.isCatchingUp)).toBe(false);
    expect(view.source.readers.size).toBe(0);
  });

  it("stops following when its last reader leaves", () => {
    const view = follow("a");
    view.stop();
    expect(view.source.readers.size).toBe(0);
    expect(view.stopEvents).toHaveBeenCalledOnce();
    view.isVisible.set(false);
    view.isVisible.set(true);
    expect(view.source.readers.size).toBe(0);
  });
});

describe("a change that DataFn reads record by record", () => {
  const recordSaved = { ...nodeSaved, action: "merge", ids: ["node:a"] };
  const rows = (label: string) => [{ id: "node:a", label }] as any;

  it("stays due until its read ends, however long that takes", async () => {
    const view = follow(rows("a"));
    view.change(recordSaved);
    view.source.emit(rows("optimistic"));
    await nextFrame();
    await nextFrame();
    view.change(recordSaved);
    await nextFrame();
    await nextFrame();
    view.isVisible.set(false);
    expect(view.source.readers.size).toBe(0);
    view.isVisible.set(true);
    await nextFrame();
    expect(view.source.readers.size).toBe(1);
  });

  it("lets go when covered between that read's end and the queued one", async () => {
    const view = follow(rows("a"));
    view.change(recordSaved);
    await nextFrame();
    view.change(recordSaved);
    await nextFrame();
    view.source.emit(rows("b"));
    view.isVisible.set(false);
    expect(view.source.readers.size).toBe(0);
  });

  it.each([
    ["before", true],
    ["after", false]
  ])(
    "stays due through queued reads when a change shows %s it is heard of",
    async (_, isShownFirst) => {
      const view = follow(rows("a"));
      const save = (label: string) => {
        if (isShownFirst) view.source.emit(rows(label));
        view.change(recordSaved);
        if (!isShownFirst) view.source.emit(rows(label));
      };
      save("first");
      await nextFrame();
      save("second");
      await nextFrame();
      view.source.emit(rows("first read"));
      await nextFrame();
      await nextFrame();
      view.change({ ...nodeSaved, action: "insert", ids: ["node:b"] });
      await nextFrame();
      await nextFrame();
      view.isVisible.set(false);
      expect(view.source.readers.size).toBe(0);
    }
  );

  it("queues a change made in the frame that starts the read", async () => {
    const view = follow(rows("a"));
    view.change(recordSaved);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    view.change(recordSaved);
    await nextFrame();
    view.source.emit(rows("first read"));
    await nextFrame();
    await nextFrame();
    view.change({ ...nodeSaved, action: "insert", ids: ["node:b"] });
    await nextFrame();
    await nextFrame();
    view.isVisible.set(false);
    expect(view.source.readers.size).toBe(0);
    view.isVisible.set(true);
    await nextFrame();
    expect(view.source.readers.size).toBe(1);
  });

  it("counts a change made just after the queued read could start", async () => {
    const view = follow(rows("a"));
    view.change(recordSaved);
    await nextFrame();
    view.change(recordSaved);
    await nextFrame();
    view.source.emit(rows("first read"));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    view.change(recordSaved);
    await nextFrame();
    await nextFrame();
    view.source.emit(rows("second read"));
    await nextFrame();
    await nextFrame();
    view.isVisible.set(false);
    expect(view.source.readers.size).toBe(0);
  });

  it("is no longer due once every queued read has ended", async () => {
    const view = follow(rows("a"));
    view.change(recordSaved);
    await nextFrame();
    view.change(recordSaved);
    await nextFrame();
    view.source.emit(rows("first read"));
    await nextFrame();
    await nextFrame();
    view.source.emit(rows("second read"));
    await nextFrame();
    view.isVisible.set(false);
    expect(view.source.readers.size).toBe(1);
  });

  it("is no longer due once its value has arrived", async () => {
    const view = follow(rows("a"));
    view.change(recordSaved);
    await nextFrame();
    view.source.emit(rows("b"));
    await nextFrame();
    view.isVisible.set(false);
    expect(view.source.readers.size).toBe(1);
  });

  it("counts records held by id, and no record the view does not show", async () => {
    const byId = follow({ "node:a": { label: "a" } } as any);
    byId.change(recordSaved);
    await nextFrame();
    byId.isVisible.set(false);
    expect(byId.source.readers.size).toBe(0);

    const other = follow(rows("a"));
    other.change({ ...recordSaved, ids: ["node:other"] });
    await nextFrame();
    other.isVisible.set(false);
    expect(other.source.readers.size).toBe(1);
  });
});

describe("untilVisible", () => {
  it("waits for the view, or for the abort", async () => {
    const isVisible = writable(false);
    const aborter = new AbortController();
    const done: string[] = [];
    void untilVisible(isVisible).then(() => done.push("visible"));
    void untilVisible(isVisible, aborter.signal).then(() => done.push("abort"));
    await Promise.resolve();
    expect(done).toEqual([]);
    aborter.abort();
    await Promise.resolve();
    expect(done).toEqual(["abort"]);
    isVisible.set(true);
    await Promise.resolve();
    expect(done).toEqual(["abort", "visible"]);
  });
});
