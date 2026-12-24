import { describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import type { DatafnSignal } from "@datafn/client";
import { datafn } from "@nucleum/datafn/datafn.store";
import { signalWhileVisible } from "./visible-signal";

vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: { subscribe: vi.fn() }
}));

type Listener = Parameters<typeof datafn.subscribe>[0];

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
  return {
    readers,
    state,
    emit(value: string, patch: Partial<typeof state> = {}) {
      Object.assign(state, { loading: false, refreshing: false }, patch, {
        value
      });
      readers.forEach((reader) => reader(value));
    },
    signal: {
      get: () => state.value,
      subscribe(reader: (value: string) => void) {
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
    } as DatafnSignal<string>
  };
}

/** Waits until DataFn has handled the changes made so far, and a view follows. */
function nextFrame() {
  return new Promise<void>((resolve) =>
    requestAnimationFrame(() => setTimeout(() => setTimeout(resolve)))
  );
}

/** Follows a source through `signalWhileVisible` and records what it shows. */
function follow(initial?: string) {
  let publish: Listener = () => {};
  const stopEvents = vi.fn();
  vi.mocked(datafn.subscribe).mockImplementation((listener: Listener) => {
    publish = listener;
    return stopEvents;
  });
  const source = createSource(initial);
  const isVisible = writable(true);
  const isCatchingUp = writable(false);
  const shown: string[] = [];
  const signal = signalWhileVisible(() => source.signal, {
    isVisible,
    resources: ["node", "file"],
    isCatchingUp
  });
  const stop = signal.subscribe((value) => shown.push(value));
  return {
    source,
    isVisible,
    isCatchingUp,
    shown,
    signal,
    stop,
    stopEvents,
    change: (event: object) => publish(event as Parameters<Listener>[0])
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
    view.isVisible.set(true);
    await nextFrame();
    expect(view.source.readers.size).toBe(1);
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
