import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/svelte";
import { createRawSnippet, mount, unmount, type Component } from "svelte";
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
vi.mock(
  "$app/stores",
  () => import("../../../tests/fixtures/sveltekit/stores")
);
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
const sessionId = "session:covered-session";
const day = new Date(2026, 0, 15);

let disconnect: () => Promise<void>;
let reads: string[] = [];
let searches = 0;
/** Holds queries back, as a slow connection does. */
let slowReads: Promise<void> | undefined;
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
  disconnect = await connectDatafnRemote(
    "user:hidden-view-reads-test",
    async (request: Request) => {
      lastActivityAt = performance.now();
      const { pathname } = new URL(request.url);
      if (pathname.endsWith("/search")) searches += 1;
      if (pathname.endsWith("/query")) {
        const query = await request.text();
        if (JSON.parse(query).resource === "kv") return;
        reads.push(query);
        await slowReads;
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
    if (!screen.queryByPlaceholderText(/^Search/)) {
      await fireEvent.click(screen.getByRole("button", { name: "Search" }));
    }
    const box = await screen.findByPlaceholderText(/^Search/);
    await fireEvent.input(box, { target: { value: "First" } });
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
