import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Resource } from "@nucleum/datafn/resource.enum";
import { configureRecentsHost } from "./recent-host";
import { RecentsStore } from "./recent.store";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  table: vi.fn(),
  error: vi.fn(),
  runtime: { storage: undefined as unknown }
}));
vi.mock("@nucleum/datafn/datafn.store", async () => {
  const { readable } = await import("svelte/store");
  return {
    datafn: { query: mocks.query, table: mocks.table },
    datafnRuntime: readable(mocks.runtime)
  };
});
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { log: vi.fn(), error: mocks.error }
}));

const resources = [Resource.node, Resource.task, Resource.collection];

function ids(store: RecentsStore) {
  return store.resolve().map((record) => record.id);
}

/** Fakes local tables that are ready except for the named resources. */
function useLocalTables(hydrating: Resource[], changes: unknown[] = []) {
  mocks.runtime.storage = {
    changelogList: async () => changes,
    getHydrationState: async (resource: Resource) =>
      hydrating.includes(resource) ? "hydrating" : "ready"
  };
}

/** Lists the resources of every array query that was sent. */
function queriedResources() {
  return mocks.query.mock.calls.map(([queries]) =>
    queries.map((query: { resource: Resource }) => query.resource)
  );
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
  mocks.runtime.storage = undefined;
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

  it("ends empty after a failed load without opened records and tries again on the next use", async () => {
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

  it("keeps showing records opened before, during and after a failed load", async () => {
    const open = (id: string, time: number) =>
      store.add({ id }, { type: Resource.node, timestamp: new Date(time) });
    mocks.query.mockRejectedValueOnce(new Error("query failed"));
    const store = new RecentsStore();
    open("node:before", 5000);
    const load = store.ensureLoaded();
    open("node:during", 6000);
    await load;
    expect(store.get().isInitialized).toBe(true);
    expect(ids(store)).toEqual(["node:during", "node:before"]);
    open("node:after", 7000);
    expect(ids(store)).toEqual(["node:after", "node:during", "node:before"]);

    mocks.query.mockResolvedValueOnce([
      { data: [{ id: "node:loaded", updatedAt: 1000 }] },
      { data: [] },
      { data: [] }
    ]);
    await store.ensureLoaded();
    expect(ids(store)).toEqual([
      "node:after",
      "node:during",
      "node:before",
      "node:loaded"
    ]);
  });

  it("reads ready tables apart from the one request for tables still hydrating", async () => {
    useLocalTables([Resource.task]);
    mocks.query.mockImplementation(
      async (queries: { resource: Resource }[]) =>
        queries.map(({ resource }) => ({
          data: [{ id: `${resource}:fake`, updatedAt: 1000 }]
        }))
    );
    const store = new RecentsStore();
    await store.ensureLoaded();
    await store.ensureLoaded();
    expect(queriedResources()).toEqual([
      [Resource.node, Resource.collection],
      [Resource.task]
    ]);
    expect(ids(store).sort()).toEqual([
      "collection:fake",
      "node:fake",
      "task:fake"
    ]);
  });

  it("shows ready tables when the request is refused and reads the rest later", async () => {
    useLocalTables([Resource.task]);
    mocks.query.mockImplementation(
      async (queries: { resource: Resource }[]) => {
        if (queries.some(({ resource }) => resource === Resource.task)) {
          throw new Error("remote query refused");
        }
        return queries.map(({ resource }) => ({
          data: [{ id: `${resource}:fake`, updatedAt: 1000 }]
        }));
      }
    );
    const store = new RecentsStore();
    await store.ensureLoaded();
    expect(ids(store).sort()).toEqual(["collection:fake", "node:fake"]);
    expect(mocks.error).toHaveBeenCalledOnce();

    useLocalTables([]);
    mocks.query.mockClear();
    mocks.query.mockResolvedValue([
      { data: [] },
      { data: [{ id: "task:fake", updatedAt: 2000 }] },
      { data: [] }
    ]);
    await store.ensureLoaded();
    await store.ensureLoaded();
    expect(queriedResources()).toEqual([resources]);
    expect(ids(store)[0]).toBe("task:fake");
  });

  it.each([
    ["answers without unsynced edits", false],
    ["is refused", true]
  ])(
    "reads a table that becomes ready during the request locally when the request %s",
    async (_, isRefused) => {
      const hydrating = [Resource.node, Resource.task];
      useLocalTables(hydrating);
      mocks.query.mockImplementation(
        async (queries: { resource: Resource }[]) => {
          const isRequest = queries.length === 2;
          if (isRequest) hydrating.shift();
          if (isRequest && isRefused) throw new Error("remote query refused");
          return queries.map(({ resource }) => ({
            data: [
              { id: `${resource}:${isRequest ? "server" : "local"}`, updatedAt: 1 }
            ]
          }));
        }
      );
      const store = new RecentsStore();
      await store.ensureLoaded();
      expect(queriedResources()).toEqual([
        [Resource.collection],
        [Resource.node, Resource.task],
        [Resource.node]
      ]);
      expect(ids(store).sort()).toEqual([
        "collection:local",
        "node:local",
        ...(isRefused ? [] : ["task:server"])
      ]);
    }
  );

  it("applies unsynced edits to the rows of tables still hydrating", async () => {
    const edit = (id: string, operation: string, fields = {}) => ({
      mutation: { resource: Resource.task, id, operation, ...fields },
      timestampMs: 9000
    });
    useLocalTables(resources, [
      edit("task:renamed", "merge", { record: { label: "new" } }),
      edit("task:archived", "archive"),
      edit("task:trashed", "trash"),
      edit("task:deleted", "delete"),
      edit("task:restored", "archive"),
      edit("task:restored", "unarchive"),
      { ...edit("task:synced", "archive"), settled: true }
    ]);
    const names = ["renamed", "archived", "trashed", "deleted", "restored", "synced"];
    mocks.query.mockResolvedValue([
      { data: [{ id: "node:fake", updatedAt: 1000 }] },
      {
        data: names.map((name, index) => ({
          id: `task:${name}`,
          label: "old",
          updatedAt: 2000 - index
        }))
      },
      { data: [] }
    ]);
    const store = new RecentsStore();
    await store.ensureLoaded();
    expect(mocks.query).toHaveBeenCalledOnce();
    expect(ids(store)).toEqual([
      "task:renamed",
      "task:restored",
      "task:synced",
      "node:fake"
    ]);
    expect(store.resolve()[0].label).toBe("new");
  });

  it("keeps the other values of an object field that an unsynced edit changes", async () => {
    useLocalTables(resources, [
      {
        mutation: {
          resource: Resource.node,
          id: "node:fake",
          operation: "merge",
          record: { config: { readingWidth: "full" } }
        },
        timestampMs: 9000
      }
    ]);
    mocks.query.mockResolvedValue([
      {
        data: [
          {
            id: "node:fake",
            config: { readingWidth: "narrow", isFake: true },
            updatedAt: new Date(1000)
          }
        ]
      },
      { data: [] },
      { data: [] }
    ]);
    const store = new RecentsStore();
    await store.ensureLoaded();
    expect(store.resolve()).toEqual([
      {
        id: "node:fake",
        config: { readingWidth: "full", isFake: true },
        updatedAt: new Date(9000)
      }
    ]);
  });

  it("replays an objective move addressed to its old and new parents", async () => {
    configureRecentsHost({ resources: () => [Resource.objective] });
    const oldParent = "objective:old";
    const newParent = "objective:new";
    const child = "objective:child";
    useLocalTables([Resource.objective], [
      {
        mutation: {
          resource: Resource.objective,
          operation: "unrelate",
          id: oldParent,
          relations: { children: [child] }
        },
        timestampMs: 2000
      },
      {
        mutation: {
          resource: Resource.objective,
          operation: "relate",
          id: newParent,
          relations: { children: [child] }
        },
        timestampMs: 3000
      },
      {
        mutation: {
          resource: Resource.objective,
          operation: "merge",
          id: child,
          record: { sortOrder: 1 }
        },
        timestampMs: 4000
      }
    ]);
    mocks.query.mockResolvedValue([
      {
        data: [
          { id: oldParent, parentPath: "", updatedAt: 1000 },
          { id: newParent, parentPath: "", updatedAt: 1000 },
          { id: child, parentId: oldParent, parentPath: oldParent, updatedAt: 1000 }
        ]
      }
    ]);

    const store = new RecentsStore();
    await store.ensureLoaded();

    expect(store.resolve().find(({ id }) => id === child)).toMatchObject({
      parentId: newParent,
      parentPath: newParent,
      sortOrder: 1
    });
    expect(queriedResources()).toEqual([[Resource.objective]]);
  });

  it("shows only opened records when the request fails and the ready tables have none", async () => {
    useLocalTables([Resource.task]);
    mocks.query.mockImplementation(
      async (queries: { resource: Resource }[]) => {
        if (queries.some(({ resource }) => resource === Resource.task)) {
          throw new Error("remote query refused");
        }
        return queries.map(() => ({ data: [] }));
      }
    );
    const store = new RecentsStore();
    store.add(
      { id: "node:opened" },
      { type: Resource.node, timestamp: new Date(5000) }
    );
    await store.ensureLoaded();
    expect(store.get().isInitialized).toBe(true);
    expect(ids(store)).toEqual(["node:opened"]);

    useLocalTables([]);
    mocks.query.mockResolvedValue([{ data: [] }, { data: [] }, { data: [] }]);
    await store.ensureLoaded();
    expect(ids(store)).toEqual(["node:opened"]);
  });

  it("replaces the rows of a partial load on retry and keeps opened records", async () => {
    useLocalTables([Resource.task]);
    mocks.query.mockImplementation(
      async (queries: { resource: Resource }[]) => {
        if (queries.some(({ resource }) => resource === Resource.task)) {
          throw new Error("remote query refused");
        }
        return queries.map(({ resource }) => ({
          data: [{ id: `${resource}:archived-later`, updatedAt: 1000 }]
        }));
      }
    );
    const store = new RecentsStore();
    await store.ensureLoaded();
    expect(ids(store)).toHaveLength(2);
    store.add(
      { id: "node:opened" },
      { type: Resource.node, timestamp: new Date(5000) }
    );

    useLocalTables([]);
    mocks.query.mockResolvedValue([{ data: [] }, { data: [] }, { data: [] }]);
    await store.ensureLoaded();
    expect(ids(store)).toEqual(["node:opened"]);
  });

  it("sends one request when a subscriber asks for the list as it changes", async () => {
    mocks.query.mockResolvedValue([{ data: [] }, { data: [] }, { data: [] }]);
    const store = new RecentsStore();
    const stop = store.subscribe(({ isInitialized }) => {
      if (!isInitialized) void store.ensureLoaded();
    });
    await store.ensureLoaded();
    stop();
    expect(mocks.query).toHaveBeenCalledOnce();
  });

  it("does not report the failure of a load from an earlier session", async () => {
    mocks.query.mockRejectedValueOnce(new Error("query failed"));
    const store = new RecentsStore();
    const load = store.ensureLoaded();
    store.reset();
    await load;
    expect(mocks.error).not.toHaveBeenCalled();
    expect(store.get()).toEqual({ recents: [], isInitialized: false });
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

describe("a load without an answer", () => {
  const LIMIT_MS = 10_000;
  const nodeRows = (...ids: string[]) => [
    { data: ids.map((id, index) => ({ id, updatedAt: 1000 - index })) },
    { data: [] },
    { data: [] }
  ];

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A store with one opened record whose first load got no answer in time. */
  async function unansweredStore() {
    const request = deferredQuery();
    const store = new RecentsStore();
    store.add(
      { id: "node:opened" },
      { type: Resource.node, timestamp: new Date(5000) }
    );
    const load = store.ensureLoaded();
    await vi.advanceTimersByTimeAsync(LIMIT_MS - 1);
    expect(store.get().isInitialized).toBe(false);
    expect(ids(store)).toEqual(["node:opened"]);
    await vi.advanceTimersByTimeAsync(1);
    await load;
    return { store, request };
  }

  it("ends after 10 seconds, keeps opened records and asks again on the next use", async () => {
    const { store } = await unansweredStore();
    expect(store.get().isInitialized).toBe(true);
    expect(ids(store)).toEqual(["node:opened"]);
    expect(mocks.error).toHaveBeenCalledOnce();

    mocks.query.mockResolvedValueOnce(nodeRows("node:loaded"));
    await store.ensureLoaded();
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(ids(store)).toEqual(["node:opened", "node:loaded"]);
  });

  it("takes an answer that comes later, without a second copy or request", async () => {
    const { store, request } = await unansweredStore();
    request.resolve(nodeRows("node:opened", "node:late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.get().isInitialized).toBe(true);
    expect(ids(store)).toEqual(["node:opened", "node:late"]);
    await store.ensureLoaded();
    expect(mocks.query).toHaveBeenCalledOnce();
  });

  it("keeps a late answer when the next load also gets none", async () => {
    const { store, request } = await unansweredStore();
    deferredQuery();
    const retry = store.ensureLoaded();
    request.resolve(nodeRows("node:late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.get().isInitialized).toBe(false);
    expect(ids(store)).toEqual(["node:opened", "node:late"]);
    await vi.advanceTimersByTimeAsync(LIMIT_MS);
    await retry;
    expect(store.get().isInitialized).toBe(true);
    expect(ids(store)).toEqual(["node:opened", "node:late"]);
  });

  it("ignores a late answer after a newer load has answered or the session ended", async () => {
    const { store, request } = await unansweredStore();
    mocks.query.mockResolvedValueOnce(nodeRows("node:newer"));
    await store.ensureLoaded();
    request.resolve(nodeRows("node:late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(store)).toEqual(["node:opened", "node:newer"]);

    const ended = await unansweredStore();
    ended.store.reset();
    ended.request.resolve(nodeRows("node:late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(ended.store.get()).toEqual({ recents: [], isInitialized: false });
  });

  it("shows the ready tables when the request for the others gets no answer", async () => {
    useLocalTables([Resource.task]);
    mocks.query.mockImplementation((queries: { resource: Resource }[]) =>
      queries.some(({ resource }) => resource === Resource.task)
        ? new Promise(() => {})
        : Promise.resolve(
            queries.map(({ resource }) => ({
              data: [{ id: `${resource}:local`, updatedAt: 1000 }]
            }))
          )
    );
    const store = new RecentsStore();
    const load = store.ensureLoaded();
    await vi.advanceTimersByTimeAsync(LIMIT_MS);
    await load;
    expect(ids(store).sort()).toEqual(["collection:local", "node:local"]);
  });

  /** Fakes local reads of ready tables and a request that is never answered. */
  function useSilentServer(hydrating: Resource[]) {
    useLocalTables(hydrating);
    mocks.query.mockImplementation((queries: { resource: Resource }[]) =>
      queries.some(({ resource }) => hydrating.includes(resource))
        ? new Promise(() => {})
        : Promise.resolve(
            queries.map(({ resource }) => ({
              data: [{ id: `${resource}:local`, updatedAt: 1000 }]
            }))
          )
    );
  }

  it("shows a table that becomes ready while the request gets no answer", async () => {
    const hydrating = [Resource.node, Resource.task];
    useSilentServer(hydrating);
    const store = new RecentsStore();
    const load = store.ensureLoaded();
    await vi.advanceTimersByTimeAsync(LIMIT_MS / 2);
    hydrating.shift();
    await vi.advanceTimersByTimeAsync(LIMIT_MS / 2 - 1);
    expect(store.get().isInitialized).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await load;
    expect(ids(store).sort()).toEqual(["collection:local", "node:local"]);
    expect(queriedResources()).toEqual([
      [Resource.collection],
      [Resource.node, Resource.task],
      [Resource.node]
    ]);
  });

  it("reports a table that becomes ready just before the limit as late rows", async () => {
    const hydrating = [Resource.node, Resource.task];
    useSilentServer(hydrating);
    const store = new RecentsStore();
    const onLateRows = vi.fn();
    void store.ensureLoaded(onLateRows);
    await vi.advanceTimersByTimeAsync(LIMIT_MS - 1);
    hydrating.shift();
    await vi.advanceTimersByTimeAsync(1);
    expect(onLateRows).toHaveBeenCalledOnce();
    expect(ids(store).sort()).toEqual(["collection:local", "node:local"]);
  });

  it("reports late rows once, and only after a load that ended without them", async () => {
    const request = deferredQuery();
    const store = new RecentsStore();
    const onLateRows = vi.fn();
    const load = store.ensureLoaded(onLateRows);
    await vi.advanceTimersByTimeAsync(LIMIT_MS);
    await load;
    expect(onLateRows).not.toHaveBeenCalled();
    request.resolve(nodeRows("node:late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(onLateRows).toHaveBeenCalledOnce();

    const onLateRowsOfLoaded = vi.fn();
    await store.ensureLoaded(onLateRowsOfLoaded);
    expect(mocks.query).toHaveBeenCalledOnce();
    expect(onLateRows).toHaveBeenCalledOnce();
    expect(onLateRowsOfLoaded).not.toHaveBeenCalled();
  });

  it("still tells a waiting picker when its retry answers after an older late reply", async () => {
    const { store, request } = await unansweredStore();
    const retry = deferredQuery();
    const onLateRows = vi.fn(() => ids(store));
    const load = store.ensureLoaded(onLateRows);
    await vi.advanceTimersByTimeAsync(LIMIT_MS);
    await load;

    request.resolve(nodeRows("node:older"));
    await vi.advanceTimersByTimeAsync(0);
    retry.resolve(nodeRows("node:newer"));
    await vi.advanceTimersByTimeAsync(0);

    expect(onLateRows.mock.results.map(({ value }) => value)).toEqual([
      ["node:opened", "node:older"],
      ["node:opened", "node:newer"]
    ]);
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });

  it("keeps newer rows of a partial retry when the first answer comes late", async () => {
    useLocalTables([Resource.task]);
    const answers: ((results: unknown[]) => void)[] = [];
    let isArchived = false;
    mocks.query.mockImplementation((queries: { resource: Resource }[]) => {
      if (queries.some(({ resource }) => resource === Resource.task)) {
        if (answers.length > 0) return Promise.reject(new Error("refused"));
        return new Promise((resolve) => answers.push(resolve));
      }
      return Promise.resolve(
        queries.map(({ resource }) => ({
          data:
            resource === Resource.node && !isArchived
              ? [{ id: "node:archived-later", updatedAt: 1000 }]
              : []
        }))
      );
    });
    const store = new RecentsStore();
    const load = store.ensureLoaded();
    await vi.advanceTimersByTimeAsync(LIMIT_MS);
    await load;
    expect(ids(store)).toEqual(["node:archived-later"]);

    isArchived = true;
    await store.ensureLoaded();
    expect(ids(store)).toEqual([]);

    answers[0]([{ data: [{ id: "task:late", updatedAt: 2000 }] }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(store)).toEqual(["task:late"]);
  });
});
