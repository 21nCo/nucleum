import { render, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { beforeEach, expect, it, vi } from "vitest";

const emptyComponent = vi.hoisted(() => () => ({ default: () => {} }));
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
vi.mock("@nucleum/surfaces/library/records/Records.svelte", emptyComponent);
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

beforeEach(() => {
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
