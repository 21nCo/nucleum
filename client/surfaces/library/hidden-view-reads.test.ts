import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/svelte";
import { createRawSnippet, mount, unmount, type Component } from "svelte";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { datafn } from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { Arrangement } from "@21n/ui/elements/direction.enum";
import ContextZonePaneScope from "@nucleum/shell/topNav/contextZone/ContextZonePaneScope.svelte";
import {
  ContextZoneLayer,
  contextZone
} from "@nucleum/shell/topNav/contextZone/context-zone";
import CalendarColumnTasksPanel from "@nucleum/features/calendar/column/CalendarColumnTasksPanel.svelte";
import { connectDatafnRemote } from "../../../tests/fixtures/datafn-remote";
import LibraryRecordsPane from "./LibraryRecordsPane.svelte";

vi.hoisted(() => {
  window.IntersectionObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  window.matchMedia ??= (media: string) =>
    Object.assign(new EventTarget(), {
      matches: false,
      media
    }) as MediaQueryList;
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

const BASE_LAYERS = [ContextZoneLayer.BASE, ContextZoneLayer.BESIDE_BASE];
const PAGE_LAYERS = [ContextZoneLayer.PAGE, ContextZoneLayer.BESIDE_PAGE];
/** Longer than the frame DataFn waits before it re-runs a query. */
const QUIET_MS = 150;
const noteId = "node:covered-note";
const taskId = "task:covered-task";
const day = new Date(2026, 0, 15);

let disconnect: () => Promise<void>;
let reads: string[] = [];
let lastActivityAt = 0;

/** Waits until no request has started for `QUIET_MS`. */
async function untilQuiet() {
  lastActivityAt = performance.now();
  await vi.waitFor(
    () => expect(performance.now() - lastActivityAt).toBeGreaterThan(QUIET_MS),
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

/** Saves the open record `count` times, as typing in it does. */
async function save(count: number) {
  for (let index = 1; index <= count; index += 1) {
    await datafn.node.mutate({
      operation: "merge",
      id: noteId,
      record: { id: noteId, label: `Draft ${index}` }
    });
    await datafn.task.mutate({
      operation: "merge",
      id: taskId,
      record: { id: taskId, label: `Draft ${index}` }
    });
    await untilQuiet();
  }
}

beforeEach(async () => {
  reads = [];
  disconnect = await connectDatafnRemote(
    "user:hidden-view-reads-test",
    async (request: Request) => {
      lastActivityAt = performance.now();
      if (new URL(request.url).pathname.endsWith("/query")) {
        const query = await request.text();
        if (JSON.parse(query).resource !== "kv") reads.push(query);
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
      contentType: NodeType.NODULAR_MARKDOWN
    }
  });
  await datafn.task.mutate({
    operation: "insert",
    id: taskId,
    record: { id: taskId, label: "First", dateUnix: day.getTime() }
  });
});

afterEach(async () => {
  contextZone.setVisibleLayers(undefined);
  await disconnect();
});

const views = [
  {
    name: "Library",
    show: () =>
      renderInBasePage(LibraryRecordsPane as Component<any>, {
        resource: Resource.node,
        accessPoint: ResourceAccessPoint.LIBRARY,
        arrangement: Arrangement.LIST,
        isConstrainedWidth: false
      })
  },
  {
    name: "Calendar",
    show: () =>
      renderInBasePage(CalendarColumnTasksPanel as Component<any>, {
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
