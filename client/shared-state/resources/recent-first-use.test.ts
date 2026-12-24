import { beforeEach, describe, expect, it, vi } from "vitest";
import { Resource } from "@nucleum/datafn/resource.enum";
import { configureRecentsHost } from "./recent-host";
import { RecentsStore } from "./recent.store";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  table: vi.fn(),
  error: vi.fn()
}));
vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: { query: mocks.query, table: mocks.table }
}));
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { log: vi.fn(), error: mocks.error }
}));

const resources = [Resource.node, Resource.task, Resource.collection];

function ids(store: RecentsStore) {
  return store.resolve().map((record) => record.id);
}

function deferredQuery() {
  let resolve: (results: { data: unknown[] }[]) => void = () => {};
  mocks.query.mockReturnValueOnce(
    new Promise((settle) => {
      resolve = settle;
    })
  );
  return { resolve: (results: { data: unknown[] }[]) => resolve(results) };
}

beforeEach(() => {
  vi.resetAllMocks();
  configureRecentsHost({ resources: () => resources });
});

describe("recent records on first use", () => {
  it("sends nothing at app start and one request for all resources on first use", async () => {
    mocks.query.mockResolvedValue([
      { data: [{ id: "node:fake", updatedAt: 1000 }] },
      { data: [{ id: "task:fake", updatedAt: 3000 }] },
      { data: [{ id: "collection:fake", updatedAt: 2000 }] }
    ]);
    const store = new RecentsStore();
    store.reset();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(store.get().isInitialized).toBe(false);

    await Promise.all([store.ensureLoaded(), store.ensureLoaded()]);
    await store.ensureLoaded();

    expect(mocks.query).toHaveBeenCalledOnce();
    expect(mocks.query).toHaveBeenCalledWith(
      resources.map((resource) => ({
        resource,
        sort: ["-updatedAt"],
        limit: 20,
        metadata: { includeTrashed: false, includeArchived: false }
      }))
    );
    expect(mocks.table).not.toHaveBeenCalled();
    expect(store.get().isInitialized).toBe(true);
    expect(ids(store)).toEqual(["task:fake", "collection:fake", "node:fake"]);
    expect(store.resolve({ type: Resource.task })).toHaveLength(1);
  });

  it("keeps records opened before and during the load", async () => {
    const request = deferredQuery();
    const store = new RecentsStore();
    store.add(
      { id: "node:before", label: "opened" },
      { type: Resource.node, timestamp: new Date(5000) }
    );
    const load = store.ensureLoaded();
    store.add(
      { id: "task:during" },
      { type: Resource.task, timestamp: new Date(6000) }
    );
    request.resolve([
      {
        data: [
          { id: "node:before", label: "loaded", updatedAt: 1000 },
          { id: "node:loaded", updatedAt: 2000 }
        ]
      },
      { data: [] },
      { data: [] }
    ]);
    await load;
    expect(ids(store)).toEqual(["task:during", "node:before", "node:loaded"]);
    expect(store.resolve()[1].label).toBe("opened");
  });

  it("takes the loaded copy of a record edited after it was opened", async () => {
    mocks.query.mockResolvedValue([
      { data: [{ id: "node:fake", label: "edited", updatedAt: 9000 }] },
      { data: [] },
      { data: [] }
    ]);
    const store = new RecentsStore();
    store.add(
      { id: "node:fake", label: "opened" },
      { type: Resource.node, timestamp: new Date(5000) }
    );
    await store.ensureLoaded();
    expect(store.resolve()).toEqual([
      { id: "node:fake", label: "edited", updatedAt: 9000 }
    ]);
  });

  it("ends empty after a failed load and tries again on the next use", async () => {
    mocks.query.mockRejectedValueOnce(new Error("query failed"));
    const store = new RecentsStore();
    await store.ensureLoaded();
    expect(store.get()).toEqual({ recents: [], isInitialized: true });
    expect(mocks.error).toHaveBeenCalledOnce();

    const request = deferredQuery();
    const retry = store.ensureLoaded();
    expect(store.get().isInitialized).toBe(false);
    request.resolve([
      { data: [{ id: "node:fake", updatedAt: 1000 }] },
      { data: [] },
      { data: [] }
    ]);
    await retry;
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(ids(store)).toEqual(["node:fake"]);
  });

  it("drops the records and the running load of an earlier session", async () => {
    const request = deferredQuery();
    const store = new RecentsStore();
    store.add(
      { id: "node:earlier" },
      { type: Resource.node, timestamp: new Date(5000) }
    );
    const load = store.ensureLoaded();
    store.reset();
    request.resolve([
      { data: [{ id: "node:earlier-loaded", updatedAt: 1000 }] },
      { data: [] },
      { data: [] }
    ]);
    await load;
    expect(store.get()).toEqual({ recents: [], isInitialized: false });

    mocks.query.mockResolvedValueOnce([
      { data: [{ id: "node:current", updatedAt: 1000 }] },
      { data: [] },
      { data: [] }
    ]);
    await store.ensureLoaded();
    expect(ids(store)).toEqual(["node:current"]);
  });
});
