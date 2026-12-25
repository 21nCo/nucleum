import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { createRawSnippet, mount, unmount, type Component } from "svelte";
import { fromStore, writable, type Writable } from "svelte/store";
import { page } from "$app/stores";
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
const linkTagId = "linkTag:covered-relation";
const spaceId = "space:covered-space";
const sessionId = "session:covered-session";
const day = new Date(2026, 0, 15);

let disconnect: () => Promise<void>;
let reads: string[] = [];
let searches = 0;
/** Holds queries back, as a slow connection does. */
let slowReads: Promise<void> | undefined;
/** Holds answers back that the server has already worked out. */
let slowAnswers: Promise<void> | undefined;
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
  for (const id of [noteId, taskId, objectiveId, linkTagId]) {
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
  slowAnswers = undefined;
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
    },
    () => slowAnswers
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
  await datafn.linkTag.mutate({
    operation: "insert",
    id: linkTagId,
    record: { id: linkTagId, label: "First" }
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

const views = [
  {
    name: "Library notes",
    show: () =>
      showLibrary({ resource: Resource.node, arrangement: Arrangement.LIST })
  },
  {
    name: "Library tasks",
    show: () => showLibrary({ resource: Resource.task })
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
    name: "Library relations",
    show: () => showLibrary({ resource: Resource.relation })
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

it.each([Resource.node, Resource.task])(
  "reads the later pages of the %s list once on return",
  { timeout: 30_000 },
  async (resource) => {
    await datafn.table(resource).mutate(
      Array.from({ length: 60 }, (_, index) => ({
        operation: "insert",
        id: `${resource}:row-${index}`,
        record: {
          id: `${resource}:row-${index}`,
          label: `Row ${index}`,
          ...(resource === Resource.node
            ? { body: "", contentType: NodeType.NODULAR_MARKDOWN }
            : { dateUnix: 0 })
        }
      })) as any
    );
    showLibrary({ resource, arrangement: Arrangement.LIST });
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

it.each([
  ["notes", { resource: Resource.node, isConstrainedWidth: true }],
  ["tasks", { resource: Resource.task }]
])(
  "runs a search for %s that is due while covered once on return",
  { timeout: 30_000 },
  async (_, props) => {
    datafnRuntime.set({ mode: "sync-direct" } as any);
    showLibrary({ arrangement: Arrangement.LIST, ...props });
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

describe("an older request for found tasks", { timeout: 30_000 }, () => {
  const olderIds = Array.from({ length: 52 }, (_, index) => `task:old-${index}`);
  const newerId = "task:newer";

  /** Holds the next searches back until one of the returned functions is called. */
  function holdSearches() {
    let finish = () => {};
    let fail = () => {};
    slowSearches = new Promise((resolve, reject) => {
      finish = resolve;
      fail = () => reject(new Error("No connection"));
    });
    return { finish, fail };
  }

  beforeEach(async () => {
    datafnRuntime.set({ mode: "sync-direct" } as any);
    showLibrary({ resource: Resource.task });
    await screen.findByText("First");
    foundIds = olderIds;
  });

  /** Leaves the next page, due since the list was covered, in flight. */
  async function startNextPage() {
    await search("Found");
    await vi.waitFor(
      () => expect(screen.getAllByText(/^Found/)).toHaveLength(50),
      { timeout: 5_000 }
    );
    await untilQuiet();
    contextZone.setVisibleLayers(PAGE_LAYERS);
    scrollToEnd();
    await untilQuiet();
    const older = holdSearches();
    const before = searches;
    contextZone.setVisibleLayers(BASE_LAYERS);
    await vi.waitFor(() => expect(searches).toBe(before + 1));
    return older;
  }

  /** Leaves an ordinary search in flight. */
  async function startSearch() {
    const older = holdSearches();
    const before = searches;
    await search("Found");
    await vi.waitFor(() => expect(searches).toBe(before + 1), {
      timeout: 5_000
    });
    return older;
  }

  it.each([
    { kind: "next page", start: startNextPage },
    { kind: "search", start: startSearch }
  ])("adds nothing to a newer search as a $kind", async ({ start }) => {
    const older = await start();
    slowSearches = undefined;
    foundIds = [newerId];
    await search("Found task");
    await screen.findByText(`Found ${newerId}`, {}, { timeout: 5_000 });

    foundIds = olderIds;
    older.finish();
    await untilQuiet();
    expect(screen.getAllByText(/^Found/)).toHaveLength(1);
    screen.getByText(`Found ${newerId}`);
  });

  it.each([
    { kind: "next page", start: startNextPage },
    { kind: "search", start: startSearch }
  ])("leaves a newer search loading when it fails as a $kind", async ({ start }) => {
    const older = await start();
    const newer = holdSearches();
    const before = searches;
    await search("Found task");
    await vi.waitFor(() => expect(searches).toBe(before + 1), {
      timeout: 5_000
    });
    screen.getByText("Loading");

    older.fail();
    await untilQuiet();
    screen.getByText("Loading");

    foundIds = [newerId];
    newer.finish();
    await screen.findByText(`Found ${newerId}`);
    expect(screen.queryByText("Loading")).toBeNull();
  });
});

it(
  "adds the next page of found tasks that came due while covered",
  { timeout: 30_000 },
  async () => {
    datafnRuntime.set({ mode: "sync-direct" } as any);
    showLibrary({ resource: Resource.task });
    await screen.findByText("First");
    foundIds = Array.from({ length: 52 }, (_, index) => `task:found-${index}`);
    await search("Found");
    await vi.waitFor(
      () => expect(screen.getAllByText(/^Found/)).toHaveLength(50),
      { timeout: 5_000 }
    );
    await untilQuiet();
    const row = screen.getByText("Found task:found-0");
    const before = searches;

    contextZone.setVisibleLayers(PAGE_LAYERS);
    scrollToEnd();
    await untilQuiet(SEARCH_DELAY_MS);
    expect(searches).toBe(before);
    contextZone.setVisibleLayers(BASE_LAYERS);
    await vi.waitFor(
      () => expect(screen.getAllByText(/^Found/)).toHaveLength(52),
      { timeout: 5_000 }
    );
    expect(searches).toBe(before + 1);
    expect(row.isConnected).toBe(true);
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
  "follows the filters of a task list first shown under an open page",
  { timeout: 30_000 },
  async () => {
    await datafn.task.mutate({
      operation: "insert",
      id: "task:archived",
      record: {
        id: "task:archived",
        label: "Archived",
        dateUnix: 0,
        isArchived: true
      }
    });
    contextZone.setVisibleLayers(PAGE_LAYERS);
    showLibrary({ resource: Resource.task });
    contextZone.setVisibleLayers(BASE_LAYERS);
    await screen.findByText("First");

    openUrl("/library/task?archived=true");
    await screen.findByText("Archived");
    expect(screen.queryByText("First")).toBeNull();
  }
);

it(
  "reads nothing while covered when a save waits behind a slow record read",
  { timeout: 30_000 },
  async () => {
    showLibrary({ resource: Resource.relation });
    await screen.findByText("First");
    await untilQuiet();
    let finishReads = () => {};
    slowReads = new Promise((resolve) => (finishReads = resolve));
    /** Without the id in the record, DataFn re-reads only this record. */
    const saveLabel = (label: string) =>
      datafn.linkTag.mutate({
        operation: "merge",
        id: linkTagId,
        record: { label }
      });
    reads = [];
    await saveLabel("Draft 1");
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0));
    await untilQuiet();
    await saveLabel("Draft 2");
    await untilQuiet();
    contextZone.setVisibleLayers(PAGE_LAYERS);
    expect(await readsDuring(() => finishReads())).toEqual([]);

    const returning = await readsDuring(() =>
      contextZone.setVisibleLayers(BASE_LAYERS)
    );
    expect(returning.length).toBeGreaterThan(0);
    expect(new Set(returning).size).toBe(returning.length);
    await screen.findByText("Draft 2");
  }
);

it(
  "reads nothing while covered when a new record waits behind a second record read",
  { timeout: 30_000 },
  async () => {
    showLibrary({ resource: Resource.relation });
    await screen.findByText("First");
    await untilQuiet();
    /** Holds the next reads back until the returned function is called. */
    const holdReads = () => {
      let finish = () => {};
      slowReads = new Promise((resolve) => (finish = resolve));
      return finish;
    };
    /** Without the id in the record, DataFn re-reads only this record. */
    const saveLabel = (label: string) =>
      datafn.linkTag.mutate({
        operation: "merge",
        id: linkTagId,
        record: { label }
      });
    const finishFirst = holdReads();
    reads = [];
    await saveLabel("Draft 1");
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0));
    await untilQuiet();
    await saveLabel("Draft 2");
    await untilQuiet();
    const finishSecond = holdReads();
    reads = [];
    finishFirst();
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0));
    await untilQuiet();
    await datafn.linkTag.mutate({
      operation: "insert",
      id: "linkTag:added-relation",
      record: { id: "linkTag:added-relation", label: "Added" }
    });
    await untilQuiet();
    contextZone.setVisibleLayers(PAGE_LAYERS);
    expect(await readsDuring(() => finishSecond())).toEqual([]);

    const returning = await readsDuring(() =>
      contextZone.setVisibleLayers(BASE_LAYERS)
    );
    expect(returning.length).toBeGreaterThan(0);
    expect(new Set(returning).size).toBe(returning.length);
    await screen.findByText("Draft 2");
    await screen.findByText("Added");
  }
);

it(
  "does not add a relation twice that was added while covered",
  { timeout: 30_000 },
  async () => {
    showLibrary({ resource: Resource.relation });
    await screen.findByText("First");
    contextZone.setVisibleLayers(PAGE_LAYERS);
    await datafn.linkTag.mutate({
      operation: "insert",
      id: "linkTag:added-relation",
      record: { id: "linkTag:added-relation", label: "Added", group: "" }
    });
    await untilQuiet();
    let finishReads = () => {};
    slowReads = new Promise((resolve) => (finishReads = resolve));
    contextZone.setVisibleLayers(BASE_LAYERS);
    await untilQuiet();
    expect(screen.queryByText("Added")).toBeNull();
    await fireEvent.input(
      screen.getByPlaceholderText("Type relation or group:relation"),
      { target: { value: "Added" } }
    );
    await fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await untilQuiet();
    finishReads();
    await screen.findByText("Added");
    await untilQuiet();

    const saved = await datafn.linkTag.query({ select: ["id", "label"] });
    expect(
      (saved.data as { label: string }[]).filter((x) => x.label === "Added")
    ).toHaveLength(1);
  }
);

describe("group renames while relations catch up", { timeout: 30_000 }, () => {
  const groupedId = "linkTag:grouped-relation";

  /** Renames the group on screen, which still has its old name. */
  async function renameGroup(name: string) {
    const card = screen.getByText("Old:").closest(".userdata") as HTMLElement;
    await fireEvent.mouseOver(card);
    await fireEvent.click(
      await screen.findByRole("button", { name: "Edit group name" })
    );
    const box = await screen.findByPlaceholderText("Edit group name");
    await fireEvent.input(box, { target: { value: name } });
    await fireEvent.keyUp(box, { key: "Enter" });
    await screen.findByText("Old:");
  }

  async function savedGroup() {
    const saved = await datafn.linkTag.query({ select: ["id", "group"] });
    return (saved.data as { id: string; group?: string }[]).find(
      (tag) => tag.id === groupedId
    )?.group;
  }

  /**
   * Leaves the list behind, with its own read held back. With `isNewRead` the
   * unread signal is dropped first, as DataFn does after five minutes, and the
   * list shows no change until its new read has ended.
   */
  async function returnWithSlowRead(isNewRead = false) {
    await datafn.linkTag.mutate({
      operation: "insert",
      id: groupedId,
      record: { id: groupedId, label: "Grouped", group: "old" }
    });
    showLibrary({ resource: Resource.relation });
    await screen.findByText("Old:");
    await untilQuiet();
    contextZone.setVisibleLayers(PAGE_LAYERS);
    await saveOnce("Draft 1");
    await untilQuiet();
    if (isNewRead) {
      datafn.linkTag
        .signal({ select: ["id", "label", "group", "updatedAt", "createdAt"] })
        .dispose();
    }
    let finish = () => {};
    slowReads = new Promise((resolve) => (finish = resolve));
    reads = [];
    contextZone.setVisibleLayers(BASE_LAYERS);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    slowReads = undefined;
    return finish;
  }

  it("saves the last name when the first rename is already saved", async () => {
    const finishList = await returnWithSlowRead(true);
    await renameGroup("first");
    await vi.waitFor(async () => expect(await savedGroup()).toBe("first"));
    await renameGroup("second");
    await vi.waitFor(async () => expect(await savedGroup()).toBe("second"));
    finishList();
    await screen.findByText("Second:");
  });

  it("saves the last name when the first rename still reads its tags", async () => {
    const finishList = await returnWithSlowRead();
    let finishLookup = () => {};
    slowAnswers = new Promise((resolve) => (finishLookup = resolve));
    await renameGroup("first");
    await untilQuiet();
    slowAnswers = undefined;
    await renameGroup("second");
    await untilQuiet();
    finishLookup();
    await untilQuiet();
    expect(await savedGroup()).toBe("second");
    finishList();
    await screen.findByText("Second:");
  });
});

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

it.each([Resource.node, Resource.task])(
  "keeps the %s list when its read on return fails, and tries again",
  { timeout: 30_000 },
  async (resource) => {
    showLibrary({ resource, arrangement: Arrangement.LIST });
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

it(
  "keeps the later pages of archived tasks when a page opens over them",
  { timeout: 30_000 },
  async () => {
    await datafn.task.mutate(
      Array.from({ length: 60 }, (_, index) => ({
        operation: "insert",
        id: `task:archived-${index}`,
        record: {
          id: `task:archived-${index}`,
          label: `Row ${index}`,
          dateUnix: 0,
          isArchived: true
        }
      })) as any
    );
    openUrl("/library/task?archived=true");
    showLibrary({ resource: Resource.task });
    await vi.waitFor(() =>
      expect(screen.getAllByText(/^Row/)).toHaveLength(50)
    );
    await readsDuring(scrollToEnd);
    expect(screen.getAllByText(/^Row/)).toHaveLength(60);

    const reopened = await readsDuring(async () => {
      contextZone.setVisibleLayers(PAGE_LAYERS);
      openUrl("/library/task?archived=true&page=note");
      await untilQuiet();
      openUrl("/library/task?archived=true");
      contextZone.setVisibleLayers(BASE_LAYERS);
    });
    expect(reopened).toEqual([]);
    expect(screen.getAllByText(/^Row/)).toHaveLength(60);
  }
);

describe("a search for archived tasks", { timeout: 30_000 }, () => {
  const renamedId = "task:archived-renamed";
  const keptId = "task:archived-kept";
  const rename = (label: string) =>
    datafn.task.mutate({
      operation: "merge",
      id: renamedId,
      record: { id: renamedId, label }
    });

  beforeEach(async () => {
    await datafn.task.mutate(
      [renamedId, keptId].map((id) => ({
        operation: "insert",
        id,
        record: { id, label: `Found ${id}`, dateUnix: 0, isArchived: true }
      })) as any
    );
    datafnRuntime.set({ mode: "sync-direct" } as any);
    openUrl("/library/task?archived=true");
    showLibrary({ resource: Resource.task });
    await screen.findByText(`Found ${renamedId}`);
    foundIds = [renamedId, keptId];
    foundFields = { isArchived: true };
    await search("Found");
    await vi.waitFor(() => expect(searches).toBe(1), { timeout: 5_000 });
    await untilQuiet(SEARCH_DELAY_MS);
    screen.getByText(`Found ${renamedId}`);
    searches = 0;
  });

  it("runs once on return after a task was renamed while covered", async () => {
    const row = screen.getByText(`Found ${keptId}`);
    contextZone.setVisibleLayers(PAGE_LAYERS);
    openUrl("/library/task?archived=true&page=task");
    foundIds = [keptId];
    await rename("Other 1");
    await rename("Other 2");
    await untilQuiet(SEARCH_DELAY_MS);
    expect(searches).toBe(0);
    screen.getByText(`Found ${renamedId}`);

    openUrl("/library/task?archived=true");
    contextZone.setVisibleLayers(BASE_LAYERS);
    await vi.waitFor(() =>
      expect(screen.queryByText(`Found ${renamedId}`)).toBeNull()
    );
    await untilQuiet(SEARCH_DELAY_MS);
    expect(searches).toBe(1);
    expect(row.isConnected).toBe(true);
  });

  it("runs once on return after an objective was archived while covered", async () => {
    contextZone.setVisibleLayers(PAGE_LAYERS);
    openUrl("/library/task?archived=true&page=objective");
    foundIds = [keptId];
    await datafn.objective.mutate({
      operation: "merge",
      id: objectiveId,
      record: { id: objectiveId, isArchived: true }
    });
    await untilQuiet(SEARCH_DELAY_MS);
    expect(searches).toBe(0);
    screen.getByText(`Found ${renamedId}`);

    openUrl("/library/task?archived=true");
    contextZone.setVisibleLayers(BASE_LAYERS);
    await vi.waitFor(() =>
      expect(screen.queryByText(`Found ${renamedId}`)).toBeNull()
    );
    await untilQuiet(SEARCH_DELAY_MS);
    expect(searches).toBe(1);
  });

  it("does not run on return when nothing changed", async () => {
    contextZone.setVisibleLayers(PAGE_LAYERS);
    openUrl("/library/task?archived=true&page=task");
    await untilQuiet();
    openUrl("/library/task?archived=true");
    contextZone.setVisibleLayers(BASE_LAYERS);
    await untilQuiet(SEARCH_DELAY_MS);
    expect(searches).toBe(0);
    screen.getByText(`Found ${renamedId}`);
  });

  it("stays loading when an older search fails after a newer one started", async () => {
    let failOlder = () => {};
    slowSearches = new Promise((_, reject) => {
      failOlder = () => reject(new Error("No connection"));
    });
    await rename("Other 1");
    await vi.waitFor(() => expect(searches).toBe(1));
    let finishNewer = () => {};
    slowSearches = new Promise((resolve) => (finishNewer = resolve));
    await search("Found task");
    await vi.waitFor(() => expect(searches).toBe(2), { timeout: 5_000 });
    screen.getByText("Loading");

    failOlder();
    await untilQuiet();
    screen.getByText("Loading");

    finishNewer();
    await screen.findByText(`Found ${renamedId}`);
    expect(screen.queryByText("Loading")).toBeNull();
  });

  it("drops a renamed task beside the open page, and shares a search between saves", async () => {
    let finishSearch = () => {};
    slowSearches = new Promise((resolve) => (finishSearch = resolve));
    await rename("Other 1");
    await vi.waitFor(() => expect(searches).toBe(1));
    await rename("Other 2");
    await rename("Other 3");
    foundIds = [keptId];
    finishSearch();
    await vi.waitFor(() =>
      expect(screen.queryByText(`Found ${renamedId}`)).toBeNull()
    );
    await untilQuiet(SEARCH_DELAY_MS);
    expect(searches).toBe(2);
    screen.getByText(`Found ${keptId}`);
  });
});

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
