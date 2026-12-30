import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { createRawSnippet, mount, unmount, type Component } from "svelte";
import { fromStore, writable, type Writable } from "svelte/store";
import { page } from "$app/stores";
import { Product } from "@nucleum/client/config/product.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { datafn, datafnRuntime } from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { Arrangement } from "@21n/ui/elements/direction.enum";
import ContextZonePaneScope from "@nucleum/shell/topNav/contextZone/ContextZonePaneScope.svelte";
import {
  ContextZoneLayer,
  contextZone
} from "@nucleum/shell/topNav/contextZone/context-zone";
import AnalyticsChartStandalone from "@nucleum/features/focus/analytics/page/AnalyticsChartStandalone.svelte";
import LogsPane from "@nucleum/features/focus/logs/LogsPane.svelte";
import CalendarColumnTasksPanel from "@nucleum/features/calendar/column/CalendarColumnTasksPanel.svelte";
import { writeResourceCopy } from "@nucleum/features/records/resource.actions";
import { PAGED_LIST_PAGE_SIZE } from "@nucleum/datafn/paged-list.store";
import { connectDatafnRemote } from "../../../tests/fixtures/datafn-remote";
import LibraryRecordsPane from "./LibraryRecordsPane.svelte";

const observers = vi.hoisted(() => {
  const callbacks = new Set<IntersectionObserverCallback>();
  window.IntersectionObserver = class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe() {
      callbacks.add(this.callback);
    }
    unobserve() {}
    disconnect() {
      callbacks.delete(this.callback);
    }
  } as unknown as typeof IntersectionObserver;
  window.matchMedia ??= (media: string) =>
    Object.assign(new EventTarget(), {
      matches: false,
      media
    }) as MediaQueryList;
  Element.prototype.animate ??= () =>
    Object.assign(new EventTarget(), { cancel() {} }) as unknown as Animation;
  return callbacks;
});
vi.mock("$app/stores", async () => {
  const { writable } = await import("svelte/store");
  return {
    page: writable({ url: new URL("https://local.nucleum.app/") })
  };
});
vi.mock(
  "@nucleum/features/memory/node/thumbnail/NodeThumbnail.svelte",
  () => import("../../../tests/fixtures/components/RecordLabelStub.svelte")
);
vi.mock(
  "@nucleum/features/focus/tasks/TaskRecords.svelte",
  () => import("../../../tests/fixtures/components/RecordLabelStub.svelte")
);
vi.mock(
  "@nucleum/features/focus/analytics/page/AnalyticsChart.svelte",
  () => import("../../../tests/fixtures/components/RecordLabelStub.svelte")
);

const BASE_LAYERS = [ContextZoneLayer.BASE, ContextZoneLayer.BESIDE_BASE];
const PAGE_LAYERS = [ContextZoneLayer.PAGE, ContextZoneLayer.BESIDE_PAGE];
/** Longer than the frame DataFn waits before it re-runs a query. */
const QUIET_MS = 150;
/** Longer than the search box waits after the last key. */
const SEARCH_DELAY_MS = 700;
const noteId = "node:covered-note";
const taskId = "task:covered-task";
const objectiveId = "objective:covered-objective";
const collectionId = "collection:covered-collection";
const spaceId = "space:covered-space";
const sessionId = "session:covered-session";
const day = new Date(2026, 0, 15);

let disconnect: () => Promise<void>;
let reads: string[] = [];
let searches = 0;
/** Holds queries back, as a slow connection does. */
let slowReads: Promise<void> | undefined;
/** Holds searches back in the same way as queries. */
let slowSearches: Promise<void> | undefined;
let isFailingReads = false;
/**
 * The records every search finds, up to the limit it asks for, in the shape
 * the lists read; the test server cannot search itself.
 */
let foundIds: string[] = [];
/** Further fields of the found records, such as whether they are archived. */
let foundFields: Record<string, unknown> = {};
let lastActivityAt = 0;

/** Waits until no request has started for `quietMs`. */
async function untilQuiet(quietMs = QUIET_MS) {
  lastActivityAt = performance.now();
  await vi.waitFor(
    () => expect(performance.now() - lastActivityAt).toBeGreaterThan(quietMs),
    { timeout: 15_000, interval: 20 }
  );
}

/** Runs `action` and returns the reads it caused. */
async function readsDuring(action: () => unknown) {
  await untilQuiet();
  reads = [];
  await action();
  await untilQuiet();
  return [...reads];
}

/** Mounts a view in the base page layer, as the shell does. */
function renderInBasePage<Props extends Record<string, unknown>>(
  component: Component<Props>,
  props: Props
) {
  const children = createRawSnippet(() => ({
    render: () => "<div></div>",
    setup: (target) => {
      const view = mount(component, { target, props });
      return () => unmount(view);
    }
  }));
  render(ContextZonePaneScope, {
    props: { id: "base", layer: ContextZoneLayer.BASE, children }
  });
}

/** Saves the open records once, as typing in them does. */
async function saveOnce(label: string) {
  for (const id of [noteId, taskId, objectiveId]) {
    await datafn.table(id.split(":")[0]).mutate({
      operation: "merge",
      id,
      record: { id, label }
    });
  }
}

/** Saves the open records `count` times and waits for the reads after each. */
async function save(count: number) {
  for (let index = 1; index <= count; index += 1) {
    await saveOnce(`Draft ${index}`);
    await untilQuiet();
  }
}

/** Changes the address, as opening or closing a page does. */
function openUrl(path: string) {
  (page as unknown as Writable<{ url: URL }>).set({
    url: new URL(path, "https://local.nucleum.app/")
  });
}

/** Reports the end of the list as scrolled into view. */
function scrollToEnd() {
  const entry = { isIntersecting: true } as IntersectionObserverEntry;
  observers.forEach((callback) =>
    callback([entry], {} as IntersectionObserver)
  );
}

beforeEach(async () => {
  reads = [];
  searches = 0;
  slowReads = undefined;
  slowSearches = undefined;
  isFailingReads = false;
  foundIds = [];
  foundFields = {};
  openUrl("/");
  disconnect = await connectDatafnRemote(
    "user:hidden-view-reads-test",
    async (request: Request) => {
      lastActivityAt = performance.now();
      const { pathname } = new URL(request.url);
      if (pathname.endsWith("/search")) {
        searches += 1;
        await slowSearches;
        const { limit } = (await request.json()) as { limit?: number };
        const results = foundIds.slice(0, limit).map((id) => ({
          resource: id.split(":")[0],
          id,
          score: 1,
          data: { id, label: `Found ${id}`, ...foundFields }
        }));
        return Response.json({ results });
      }
      if (pathname.endsWith("/query")) {
        const query = await request.text();
        if (JSON.parse(query).resource === "kv") return;
        reads.push(query);
        await slowReads;
        if (isFailingReads) throw new Error("No connection");
      }
    }
  );
  contextZone.setVisibleLayers(BASE_LAYERS);
  await datafn.node.mutate({
    operation: "insert",
    id: noteId,
    record: {
      id: noteId,
      label: "First",
      body: "",
      contentType: NodeType.NODULAR_MARKDOWN,
      isStarred: false
    }
  });
  await datafn.task.mutate({
    operation: "insert",
    id: taskId,
    record: { id: taskId, label: "First", dateUnix: day.getTime() }
  });
  await datafn.objective.mutate({
    operation: "insert",
    id: objectiveId,
    record: {
      id: objectiveId,
      label: "First",
      type: "INDEFINITE",
      status: "NOT_STARTED"
    }
  });
  await datafn.collection.mutate({
    operation: "insert",
    id: collectionId,
    record: {
      id: collectionId,
      label: "Collection",
      type: "TYPED",
      resource: Resource.node
    }
  });
  await datafn.space.mutate({
    operation: "insert",
    id: spaceId,
    record: {
      id: spaceId,
      label: "Space",
      items: [
        {
          id: "covered-item",
          type: "resource",
          resourceId: noteId,
          resourceType: Resource.node,
          label: "Stored"
        }
      ]
    }
  } as any);
  await datafn.node.mutate({
    operation: "relate",
    id: noteId,
    relations: { collections: [{ $ref: collectionId }] }
  } as any);
  await datafn.session.mutate([
    {
      operation: "insert",
      id: sessionId,
      record: {
        id: sessionId,
        type: "MANUAL_ENTRY",
        startUnix: day.getTime(),
        endUnix: day.getTime() + 1_800_000,
        elapsed: 1800,
        extended: 0,
        blocks: []
      }
    },
    {
      operation: "relate",
      id: sessionId,
      relations: {
        items: [
          {
            $ref: objectiveId,
            toResource: Resource.objective,
            sortOrder: 0,
            blocks: []
          }
        ]
      }
    }
  ] as any);
  await datafn.sessionLog.mutate({
    operation: "insert",
    id: "sessionLog:covered-log",
    record: {
      id: "sessionLog:covered-log",
      sessionId,
      startUnix: day.getTime(),
      endUnix: day.getTime() + 1_800_000,
      objectiveId,
      focus: 1800,
      breakTime: 0
    }
  });
  await untilQuiet();
  reads = [];
});

afterEach(async () => {
  contextZone.setVisibleLayers(undefined);
  datafnRuntime.set(null);
  await disconnect();
});

function showLibrary(props: Record<string, unknown>) {
  renderInBasePage(LibraryRecordsPane as Component<any>, {
    accessPoint: ResourceAccessPoint.LIBRARY,
    isConstrainedWidth: false,
    ...props
  });
}

it("shows a direct-cloud copy when refreshing the Library count fails", async () => {
  await disconnect();
  const namespace = "user:test-library-copy";
  const failedCount = vi.fn();
  let copyCommitted = false;
  disconnect = await connectDatafnRemote(namespace, async (request) => {
    const route = new URL(request.url).pathname;
    if (route.endsWith("/transact")) copyCommitted = true;
    if (copyCommitted && route.endsWith("/query") && (await request.json()).count) {
      failedCount();
      return Response.json({ ok: false, error: { code: "INTERNAL", message: "Test count failed" } }, { status: 500 });
    }
  });
  datafnRuntime.set({
    namespace,
    mode: "sync-direct",
    product: Product.NUCLEUM,
    storageDbName: null,
    remoteUrl: "https://datafn.test/datafn",
    bootResources: [],
    backgroundResources: [],
    destroy: disconnect
  });
  const original = { id: noteId, label: "First", contentType: NodeType.NODULAR_MARKDOWN, body: "" };
  await datafn.node.mutate({ operation: "insert", id: original.id, record: original });
  showLibrary({ resource: Resource.node, arrangement: Arrangement.LIST });
  await screen.findByText("First");

  await writeResourceCopy([{ ...original, id: "node:test-library-copy", label: "First (copy)" }], [], []);

  await vi.waitFor(() => expect(failedCount).toHaveBeenCalled());
  expect(await screen.findByText("First (copy)")).toBeVisible();
});

it("keeps the Library mounted through a copy refresh and pages without a fresh count", async () => {
  await disconnect();
  const namespace = "user:test-library-copy-paging";
  const startedPage = vi.fn();
  const refusedCount = vi.fn();
  let copyCommitted = false;
  let countAvailable = false;
  let finishPage = () => {};
  const heldPage = new Promise<void>((resolve) => { finishPage = resolve; });
  disconnect = await connectDatafnRemote(namespace, async (request) => {
    const route = new URL(request.url).pathname;
    if (route.endsWith("/transact")) copyCommitted = true;
    if (!copyCommitted || !route.endsWith("/query")) return;
    const query = await request.json();
    if (query.resource !== "node") return;
    if (query.count && !countAvailable) {
      refusedCount();
      return Response.json({ ok: false, error: { code: "INTERNAL", message: "Test count refused" } }, { status: 500 });
    }
    if (!query.count && !query.offset && !query.filters?.isStarred) {
      startedPage();
      await heldPage;
    }
  });
  datafnRuntime.set({
    namespace, mode: "sync-direct", product: Product.NUCLEUM,
    storageDbName: null, remoteUrl: "https://datafn.test/datafn",
    bootResources: [], backgroundResources: [], destroy: disconnect
  });
  const records = Array.from({ length: PAGED_LIST_PAGE_SIZE }, (_, index) => ({
    id: `node:test-paged-${index}`, label: `Note ${index}`, contentType: NodeType.NODULAR_MARKDOWN
  }));
  await datafn.node.mutate(records.map((record) => ({ operation: "insert", id: record.id, record })));
  showLibrary({ resource: Resource.node, arrangement: Arrangement.LIST });
  const originalRow = await screen.findByText("Note 0");
  await screen.findByText("Showing 50 of 50 nodes");

  try {
    await writeResourceCopy([{ ...records[0], id: "node:test-paged-copy", label: "Newest copy" }], [], []);
    await vi.waitFor(() => expect(startedPage).toHaveBeenCalled());
    expect.soft(originalRow).toBeVisible();
  } finally {
    finishPage();
  }

  await screen.findByText("Newest copy");
  await vi.waitFor(() => expect(refusedCount).toHaveBeenCalled());
  expect.soft(screen.queryByText("Showing 50 of 50 nodes")).toBeVisible();
  scrollToEnd();
  await vi.waitFor(() => expect(screen.getAllByText(/^Note \d+$/)).toHaveLength(50));

  countAvailable = true;
  await datafn.node.mutate({ operation: "merge", id: records[0].id, record: { label: "Updated note" } });
  await screen.findByText("Showing 51 of 51 nodes");
});

it.each([false, true])("waits for a fresh first page before paging and retries on reveal (fails while covered: %s)", async (failsWhileCovered) => {
  await disconnect();
  const namespace = "user:test-library-copy-retry";
  const rejectedPage = vi.fn();
  const laterPage = vi.fn();
  const heldPage = Promise.withResolvers<void>();
  let copied = false;
  let canReadFirstPage = false;
  disconnect = await connectDatafnRemote(namespace, async (request) => {
    const route = new URL(request.url).pathname;
    if (route.endsWith("/transact")) copied = true;
    if (!copied || !route.endsWith("/query")) return;
    const query = await request.json();
    if (query.resource !== "node" || query.count || query.filters?.isStarred) return;
    if (query.offset) laterPage();
    else if (!canReadFirstPage) {
      rejectedPage();
      if (failsWhileCovered) await heldPage.promise;
      return Response.json({ ok: false, error: { code: "INTERNAL", message: "Test page refused" } }, { status: 500 });
    }
  });
  datafnRuntime.set({
    namespace, mode: "sync-direct", product: Product.NUCLEUM,
    storageDbName: null, remoteUrl: "https://datafn.test/datafn",
    bootResources: [], backgroundResources: [], destroy: disconnect
  });
  const records = Array.from({ length: PAGED_LIST_PAGE_SIZE }, (_, index) => ({
    id: `node:test-retry-${index}`, label: `Retry note ${index}`, contentType: NodeType.NODULAR_MARKDOWN
  }));
  await datafn.node.mutate(records.map((record) => ({ operation: "insert", id: record.id, record })));
  showLibrary({ resource: Resource.node, arrangement: Arrangement.LIST });
  const originalRow = await screen.findByText("Retry note 0");
  await writeResourceCopy([{ ...records[0], id: "node:test-retry-copy", label: "Retry copy" }], [], []);
  await vi.waitFor(() => expect(rejectedPage).toHaveBeenCalled());
  scrollToEnd();
  await untilQuiet();
  expect.soft(laterPage).not.toHaveBeenCalled();
  if (!failsWhileCovered) expect(originalRow).toBeVisible();

  contextZone.setVisibleLayers(PAGE_LAYERS);
  heldPage.resolve();
  await untilQuiet();
  canReadFirstPage = true;
  contextZone.setVisibleLayers(BASE_LAYERS);
  expect(await screen.findByText("Retry copy")).toBeVisible();
  scrollToEnd();
  await vi.waitFor(() => expect(laterPage).toHaveBeenCalled());
});

const views = [
  {
    name: "Library notes",
    show: () =>
      showLibrary({ resource: Resource.node, arrangement: Arrangement.LIST })
  },
  {
    name: "Library collection previews",
    show: () =>
      showLibrary({
        resource: Resource.collection,
        arrangement: Arrangement.GRID
      })
  },
  {
    name: "Library space previews",
    show: () =>
      showLibrary({ resource: Resource.space, arrangement: Arrangement.GRID })
  },
  {
    name: "Calendar tasks",
    show: () =>
      renderInBasePage(CalendarColumnTasksPanel as Component<any>, {
        date: day
      })
  },
  {
    name: "Calendar focus history",
    show: () =>
      renderInBasePage(LogsPane as Component<any>, {
        date: day,
        context: "journal"
      })
  },
  {
    name: "Calendar focus overview",
    show: () =>
      renderInBasePage(AnalyticsChartStandalone as Component<any>, {
        date: day
      })
  }
];

describe.each(views)(
  "$name under an open page",
  { timeout: 30_000 },
  ({ show }) => {
    it("reads nothing during 10 saves and each query once on return", async () => {
      show();
      await screen.findByText("First");
      await untilQuiet();
      const queries = new Set(reads).size;
      expect(queries).toBeGreaterThan(0);

      contextZone.setVisibleLayers(PAGE_LAYERS);
      expect(await readsDuring(() => save(10))).toEqual([]);

      const returning = await readsDuring(() =>
        contextZone.setVisibleLayers(BASE_LAYERS)
      );
      expect(new Set(returning).size).toBe(returning.length);
      expect(returning.length).toBeGreaterThan(0);
      expect(returning.length).toBeLessThanOrEqual(queries);
      await screen.findByText("Draft 10");
    });

    it("reads each query once when a save lands just before the return", async () => {
      show();
      await screen.findByText("First");
      contextZone.setVisibleLayers(PAGE_LAYERS);
      const returning = await readsDuring(async () => {
        await saveOnce("Draft 1");
        contextZone.setVisibleLayers(BASE_LAYERS);
      });
      expect(new Set(returning).size).toBe(returning.length);
      expect(returning.length).toBeGreaterThan(0);
      await screen.findByText("Draft 1");
    });

    it("reads each query once more when saves land during its first read", async () => {
      let finishReads = () => {};
      slowReads = new Promise((resolve) => (finishReads = resolve));
      const covered = await readsDuring(async () => {
        show();
        await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0));
        contextZone.setVisibleLayers(PAGE_LAYERS);
        await saveOnce("Draft 1");
        await untilQuiet();
        finishReads();
      });
      expect(new Set(covered).size).toBe(covered.length);

      const returning = await readsDuring(() =>
        contextZone.setVisibleLayers(BASE_LAYERS)
      );
      expect(new Set(returning).size).toBe(returning.length);
      await screen.findByText("Draft 1");
    });

    it("reads nothing when it is covered right after a save", async () => {
      show();
      await screen.findByText("First");
      const covered = await readsDuring(async () => {
        await saveOnce("Draft 1");
        contextZone.setVisibleLayers(PAGE_LAYERS);
      });
      expect(covered).toEqual([]);

      const returning = await readsDuring(() =>
        contextZone.setVisibleLayers(BASE_LAYERS)
      );
      expect(new Set(returning).size).toBe(returning.length);
      expect(returning.length).toBeGreaterThan(0);
      await screen.findByText("Draft 1");
    });

    it("starts to read only once it is shown", async () => {
      contextZone.setVisibleLayers(PAGE_LAYERS);
      expect(await readsDuring(show)).toEqual([]);
      const returning = await readsDuring(() =>
        contextZone.setVisibleLayers(BASE_LAYERS)
      );
      expect(new Set(returning).size).toBe(returning.length);
      await screen.findByText("First");
    });

    it("reads nothing on return when nothing changed", async () => {
      show();
      await screen.findByText("First");
      const returning = await readsDuring(async () => {
        contextZone.setVisibleLayers(PAGE_LAYERS);
        await untilQuiet();
        contextZone.setVisibleLayers(BASE_LAYERS);
      });
      expect(returning).toEqual([]);
    });

    it("stays live beside an open page", async () => {
      show();
      await screen.findByText("First");
      contextZone.setVisibleLayers(BASE_LAYERS);
      expect((await readsDuring(() => save(1))).length).toBeGreaterThan(0);
      await screen.findByText("Draft 1");
    });
  }
);

it(
  "reads the later pages of the notes list once on return",
  { timeout: 30_000 },
  async () => {
    await datafn.node.mutate(
      Array.from({ length: 60 }, (_, index) => ({
        operation: "insert",
        id: `node:row-${index}`,
        record: {
          id: `node:row-${index}`,
          label: `Row ${index}`,
          body: "",
          contentType: NodeType.NODULAR_MARKDOWN
        }
      })) as any
    );
    showLibrary({ resource: Resource.node, arrangement: Arrangement.LIST });
    await vi.waitFor(() =>
      expect(screen.getAllByText(/^Row/).length).toBeGreaterThan(0)
    );
    await untilQuiet();
    const nextPage = await readsDuring(scrollToEnd);
    expect(nextPage).toHaveLength(1);
    expect(JSON.parse(nextPage[0]).offset).toBe(50);

    contextZone.setVisibleLayers(PAGE_LAYERS);
    expect(await readsDuring(() => save(3))).toEqual([]);
    const returning = await readsDuring(() =>
      contextZone.setVisibleLayers(BASE_LAYERS)
    );
    expect(new Set(returning).size).toBe(returning.length);
    expect(returning.filter((x) => JSON.parse(x).offset === 50)).toHaveLength(
      1
    );
    expect(screen.getAllByText(/^(Row|Draft)/)).toHaveLength(61);
  }
);

it(
  "runs a search for notes that is due while covered once on return",
  { timeout: 30_000 },
  async () => {
    datafnRuntime.set({ mode: "sync-direct" } as any);
    showLibrary({
      resource: Resource.node,
      arrangement: Arrangement.LIST,
      isConstrainedWidth: true
    });
    await screen.findByText("First");
    await untilQuiet();
    await search("First");
    contextZone.setVisibleLayers(PAGE_LAYERS);
    await untilQuiet(SEARCH_DELAY_MS);
    scrollToEnd();
    await untilQuiet();
    expect(searches).toBe(0);

    contextZone.setVisibleLayers(BASE_LAYERS);
    await untilQuiet();
    expect(searches).toBe(1);
  }
);

it(
  "keeps the Library's rows and scroll position while covered",
  { timeout: 30_000 },
  async () => {
    views[0].show();
    await screen.findByText("First");
    await untilQuiet();
    const row = screen.getByText("First");
    const list = screen.getByTestId("resource-records-container");
    list.scrollTop = 240;

    contextZone.setVisibleLayers(PAGE_LAYERS);
    await readsDuring(() => save(2));
    expect(row.isConnected).toBe(true);
    expect(row.textContent).toBe("First");

    contextZone.setVisibleLayers(BASE_LAYERS);
    await screen.findByText("Draft 2");
    expect(screen.getByTestId("resource-records-container")).toBe(list);
    expect(list.scrollTop).toBe(240);
  }
);

/** Opens the search box if it is closed, and types `text` in it. */
async function search(text: string) {
  if (!screen.queryByPlaceholderText(/^Search/)) {
    await fireEvent.click(screen.getByRole("button", { name: "Search" }));
  }
  const box = await screen.findByPlaceholderText(/^Search/);
  await fireEvent.input(box, { target: { value: text } });
}

it(
  "counts the results of a search that ended while covered once on return",
  { timeout: 30_000 },
  async () => {
    datafnRuntime.set({ mode: "sync-direct" } as any);
    showLibrary({ resource: Resource.node, arrangement: Arrangement.LIST });
    await screen.findByText("First");
    await untilQuiet();
    let finishSearch = () => {};
    slowSearches = new Promise((resolve) => (finishSearch = resolve));
    foundIds = [noteId];
    await search("First");
    await vi.waitFor(() => expect(searches).toBe(1), { timeout: 5_000 });
    contextZone.setVisibleLayers(PAGE_LAYERS);
    expect(await readsDuring(() => finishSearch())).toEqual([]);

    const returning = await readsDuring(() =>
      contextZone.setVisibleLayers(BASE_LAYERS)
    );
    expect(returning).toHaveLength(1);
    expect(JSON.parse(returning[0]).count).toBe(true);
    expect(searches).toBe(1);
  }
);

it(
  "stops counting found notes when the search on return fails",
  { timeout: 30_000 },
  async () => {
    datafnRuntime.set({ mode: "sync-direct" } as any);
    showLibrary({ resource: Resource.node, arrangement: Arrangement.LIST });
    await screen.findByText("First");
    await untilQuiet();
    let finishSearch = () => {};
    slowSearches = new Promise((resolve) => (finishSearch = resolve));
    foundIds = [noteId];
    await search("Found");
    await vi.waitFor(() => expect(searches).toBe(1), { timeout: 5_000 });
    contextZone.setVisibleLayers(PAGE_LAYERS);
    finishSearch();
    await screen.findByText(`Found ${noteId}`);
    await saveOnce("Draft 1");
    await untilQuiet(SEARCH_DELAY_MS);
    expect(screen.queryByText(/containing "Found"/)).toBeNull();

    const failure = Promise.reject(new Error("No connection"));
    failure.catch(() => {});
    slowSearches = failure;
    contextZone.setVisibleLayers(BASE_LAYERS);
    await vi.waitFor(() => expect(searches).toBe(2));
    await screen.findByText(/containing "Found"/);
    screen.getByText(`Found ${noteId}`);
  }
);

it(
  "follows the date of calendar tasks first shown under an open page",
  { timeout: 30_000 },
  async () => {
    const nextDay = new Date(2026, 0, 16);
    await datafn.task.mutate({
      operation: "insert",
      id: "task:next-day",
      record: {
        id: "task:next-day",
        label: "Next day",
        dateUnix: nextDay.getTime()
      }
    });
    contextZone.setVisibleLayers(PAGE_LAYERS);
    const shownDate = fromStore(writable(day));
    renderInBasePage(CalendarColumnTasksPanel as Component<any>, {
      get date() {
        return shownDate.current;
      }
    });
    contextZone.setVisibleLayers(BASE_LAYERS);
    await screen.findByText("First");

    shownDate.current = nextDay;
    await screen.findByText("Next day");
    expect(screen.queryByText("First")).toBeNull();
  }
);

it(
  "reads nothing while covered after a client switch",
  { timeout: 30_000 },
  async () => {
    views[0].show();
    await screen.findByText("First");
    contextZone.setVisibleLayers(PAGE_LAYERS);
    await datafn.switchContext({});
    expect(await readsDuring(() => save(3))).toEqual([]);

    const returning = await readsDuring(() =>
      contextZone.setVisibleLayers(BASE_LAYERS)
    );
    expect(new Set(returning).size).toBe(returning.length);
    await screen.findByText("Draft 3");
  }
);

it(
  "keeps the notes list when its read on return fails, and tries again",
  { timeout: 30_000 },
  async () => {
    showLibrary({ resource: Resource.node, arrangement: Arrangement.LIST });
    await screen.findByText("First");
    contextZone.setVisibleLayers(PAGE_LAYERS);
    await save(1);
    isFailingReads = true;
    contextZone.setVisibleLayers(BASE_LAYERS);
    await untilQuiet(SEARCH_DELAY_MS);
    screen.getByText("Draft 1");

    isFailingReads = false;
    const retried = await readsDuring(async () => {
      contextZone.setVisibleLayers(PAGE_LAYERS);
      contextZone.setVisibleLayers(BASE_LAYERS);
    });
    expect(retried.length).toBeGreaterThan(0);
    expect(new Set(retried).size).toBe(retried.length);
    screen.getByText("Draft 1");
  }
);

describe.each([
  { filter: "archived", fields: { isArchived: true } },
  { filter: "starred", fields: { isStarred: true } }
])("a search for $filter notes", { timeout: 30_000 }, ({ filter, fields }) => {
  const droppedId = "node:found-dropped";
  const keptId = "node:found-kept";
  const url = `/library/node?${filter}=true`;

  /** The element around the found notes, which a reload replaces. */
  const foundList = () =>
    [...screen.getByTestId("resource-records-container").children].find(
      (part) => part.contains(screen.getByText(`Found ${keptId}`))
    );

  beforeEach(async () => {
    datafnRuntime.set({ mode: "sync-direct" } as any);
    openUrl(url);
    showLibrary({ resource: Resource.node, arrangement: Arrangement.LIST });
    foundIds = [droppedId, keptId];
    foundFields = fields;
    await search("Found");
    await screen.findByText(`Found ${droppedId}`, {}, { timeout: 5_000 });
    await untilQuiet(SEARCH_DELAY_MS);
    searches = 0;
  });

  it("runs once on return after notes were synced while covered", async () => {
    const list = foundList();
    contextZone.setVisibleLayers(PAGE_LAYERS);
    openUrl(`${url}&page=node`);
    foundIds = [keptId];
    const sync = { clientId: "found-notes", tables: [Resource.node] };
    await datafn.sync.clone(sync);
    await datafn.sync.clone(sync);
    await untilQuiet(SEARCH_DELAY_MS);
    expect(searches).toBe(0);
    screen.getByText(`Found ${droppedId}`);

    openUrl(url);
    contextZone.setVisibleLayers(BASE_LAYERS);
    await vi.waitFor(() =>
      expect(screen.queryByText(`Found ${droppedId}`)).toBeNull()
    );
    await untilQuiet(SEARCH_DELAY_MS);
    expect(searches).toBe(1);
    expect(list?.isConnected).toBe(true);
  });

  it("does not run on return when nothing changed", async () => {
    contextZone.setVisibleLayers(PAGE_LAYERS);
    openUrl(`${url}&page=node`);
    await untilQuiet();
    openUrl(url);
    contextZone.setVisibleLayers(BASE_LAYERS);
    await untilQuiet(SEARCH_DELAY_MS);
    expect(searches).toBe(0);
    screen.getByText(`Found ${droppedId}`);
  });

  it.each([
    { name: "again while covered", changesWhileCovered: 1 },
    { name: "only just before it was covered", changesWhileCovered: 0 }
  ])(
    "runs once when notes changed $name and the list returns at once",
    async ({ changesWhileCovered }) => {
      const saveNote = (label: string) =>
        datafn.node.mutate({
          operation: "merge",
          id: noteId,
          record: { id: noteId, label }
        });
      foundIds = [keptId];
      await saveNote("Draft 1");
      contextZone.setVisibleLayers(PAGE_LAYERS);
      for (let index = 0; index < changesWhileCovered; index += 1)
        await saveNote(`Covered ${index}`);
      contextZone.setVisibleLayers(BASE_LAYERS);
      await untilQuiet(SEARCH_DELAY_MS);
      expect(searches).toBe(1);
      expect(screen.queryByText(`Found ${droppedId}`)).toBeNull();
    }
  );

  it("does not run after the list is gone", async () => {
    await datafn.node.mutate({
      operation: "merge",
      id: noteId,
      record: { id: noteId, label: "Draft 1" }
    });
    cleanup();
    await untilQuiet(SEARCH_DELAY_MS);
    expect(searches).toBe(0);
  });

  it("shares one search between saves beside the open page", async () => {
    const list = foundList();
    foundIds = [keptId];
    for (const label of ["Draft 1", "Draft 2", "Draft 3"])
      await datafn.node.mutate({
        operation: "merge",
        id: noteId,
        record: { id: noteId, label }
      });
    await vi.waitFor(
      () => expect(screen.queryByText(`Found ${droppedId}`)).toBeNull(),
      { timeout: 5_000 }
    );
    await untilQuiet(SEARCH_DELAY_MS);
    expect(searches).toBe(1);
    expect(list?.isConnected).toBe(true);
  });
});

it("uses the live count after a copy without re-reading on each live page update", async () => {
  await disconnect();
  const namespace = "user:test-library-live-count";
  let countReads = 0;
  let afterCopy = false;
  disconnect = await connectDatafnRemote(namespace, async (request) => {
    const route = new URL(request.url).pathname;
    if (!route.endsWith("/query")) return;
    const query = await request.json();
    if (query.resource === "node" && query.count && afterCopy && ++countReads > 1) {
      return Response.json({ ok: false, error: { code: "INTERNAL", message: "Repeated count failed" } }, { status: 500 });
    }
  });
  datafnRuntime.set({
    namespace, mode: "sync-direct", product: Product.NUCLEUM,
    storageDbName: null, remoteUrl: "https://datafn.test/datafn",
    bootResources: [], backgroundResources: [], destroy: disconnect
  });
  const original = { id: noteId, label: "First", contentType: NodeType.NODULAR_MARKDOWN };
  await datafn.node.mutate({ operation: "insert", id: original.id, record: original });
  showLibrary({ resource: Resource.node, arrangement: Arrangement.LIST });
  await screen.findByText("Showing 1 of 1 node");
  await writeResourceCopy([{ ...original, id: "node:test-copy", label: "First (copy)" }], [], []);
  await screen.findByText(/Showing 2 of 2 nodes/);

  afterCopy = true;
  const third = { ...original, id: "node:test-after-copy", label: "Third" };
  await datafn.node.mutate({ operation: "insert", id: third.id, record: third });
  await screen.findByText(/Showing 3 of 3 nodes/);
  expect(countReads).toBe(1);
});
