import { describe, expect, it, vi } from "vitest";
import { writable } from "svelte/store";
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
    error: null,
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

/** Follows a source through `signalWhileVisible` and records what it shows. */
function follow(initial?: string, isCatchUpReported = false) {
  let publish: Listener = () => {};
  const stopEvents = vi.fn();
  vi.mocked(datafn.subscribe).mockImplementation((listener: Listener) => {
    publish = listener;
    return stopEvents;
  });
  const source = createSource(initial);
  const isVisible = writable(true);
  const shown: string[] = [];
  const signal = signalWhileVisible(() => source.signal, {
    isVisible,
    resources: ["node", "file"],
    isCatchUpReported
  });
  const stop = signal.subscribe((value) => shown.push(value));
  return {
    source,
    isVisible,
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
  ])("lets go on %s while hidden and follows again on return", (_, event) => {
    const view = follow("a");
    view.isVisible.set(false);
    expect(view.source.readers.size).toBe(1);
    view.change(event);
    expect(view.source.readers.size).toBe(0);
    view.isVisible.set(true);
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

  it("finishes a first read that is still running when it gets hidden", () => {
    const view = follow();
    view.isVisible.set(false);
    view.change(nodeSaved);
    expect(view.source.readers.size).toBe(1);
    view.source.emit("a");
    expect(view.shown).toEqual(["a"]);
  });

  it.each([false, true])(
    "reports the read on return as refreshing only when asked: %s",
    (isReported) => {
      const view = follow("a", isReported);
      view.isVisible.set(false);
      view.change(nodeSaved);
      view.source.state.refreshing = true;
      view.isVisible.set(true);
      expect(view.signal.refreshing).toBe(isReported);
      expect(view.signal.loading).toBe(false);
      view.source.emit("b");
      expect(view.signal.refreshing).toBe(false);
    }
  );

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
