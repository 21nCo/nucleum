import { render, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const emptyComponent = vi.hoisted(() => () => ({ default: () => {} }));
const showRecords = vi.hoisted(() => vi.fn());
const browser = vi.hoisted(() => ({
  onBack: undefined as (() => void) | undefined
}));

vi.mock("$app/stores", async () => {
  const { writable } = await import("svelte/store");
  return { page: writable({ url: new URL(window.location.href) }) };
});
vi.mock("@nucleum/surfaces/library/resourceBrowser/ResourceBrowser.svelte", () => ({
  default: (_anchor: unknown, props: { onBack: () => void }) => {
    browser.onBack = props.onBack;
  }
}));
vi.mock("@nucleum/surfaces/library/records/Records.svelte", () => ({
  default: showRecords
}));
vi.mock("@nucleum/surfaces/library/LibraryRecordsPane.svelte", emptyComponent);
vi.mock(
  "@nucleum/surfaces/library/resourceSwitcher/ResourceSwitcher.svelte",
  emptyComponent
);
vi.mock("@nucleum/shell/sync/InlineSyncingFeedback.svelte", emptyComponent);

import { page } from "$app/stores";
import type { Writable } from "svelte/store";
import view from "@21n/ui/environment/view.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { configureActionRenderer } from "@nucleum/shared-state/resources/action-renderer";
import { recentsStore } from "@nucleum/shared-state/resources/recent.store";
import Library from "./Library.svelte";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

beforeEach(() => {
  showRecords.mockReset();
  browser.onBack = undefined;
  configureActionRenderer((() => {}) as never);
  view.set({ ...view.get(), isConstrainedWidth: true });
});

/** Changes the address and reports it as SvelteKit does after a navigation. */
function navigateTo(path: string) {
  window.history.replaceState({}, "", path);
  (page as unknown as Writable<{ url: URL }>).set({
    url: new URL(window.location.href)
  });
}

it.each([
  ["address", true],
  ["given path", false]
])(
  "loads recents for the overview, not for a resource view opened by its %s",
  async (_source, isRouted) => {
    const ensureLoaded = vi
      .spyOn(recentsStore, "ensureLoaded")
      .mockResolvedValue();
    navigateTo(isRouted ? "/library/task/all" : "/");
    render(Library, {
      resources: [Resource.task],
      subPath: ["task", "all"],
      isRouted
    });
    await waitFor(() => expect(browser.onBack).toBeDefined());
    await tick();
    expect(ensureLoaded).not.toHaveBeenCalled();

    browser.onBack?.();
    if (isRouted) navigateTo("/library");
    await waitFor(() => expect(ensureLoaded).toHaveBeenCalledOnce());
  }
);

it("shows opened records during a load without an answer and asks again when opened again", async () => {
  vi.useFakeTimers();
  const queryAll = vi
    .spyOn(recentsStore as unknown as { queryAll(): Promise<never> }, "queryAll")
    .mockReturnValue(new Promise(() => {}));
  navigateTo("/library");
  const openLibrary = () =>
    render(Library, { resources: [Resource.task], isRouted: true });
  const placeholders = (container: HTMLElement) =>
    container.querySelectorAll(".animate-pulse").length;

  recentsStore.reset();
  const empty = openLibrary();
  await vi.advanceTimersByTimeAsync(9_000);
  expect(placeholders(empty.container)).toBeGreaterThan(0);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(placeholders(empty.container)).toBe(0);
  empty.getByText("No recents found");
  empty.unmount();

  recentsStore.add(
    { id: "node:opened" },
    { type: Resource.node, timestamp: new Date(1000) }
  );
  const reopened = openLibrary();
  await vi.advanceTimersByTimeAsync(0);
  expect(queryAll).toHaveBeenCalledTimes(2);
  expect(recentsStore.get().isInitialized).toBe(false);
  expect(placeholders(reopened.container)).toBe(0);
  expect(showRecords.mock.calls[0][1].data).toEqual([{ id: "node:opened" }]);
});
