import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
});

vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { error: vi.fn(), log: vi.fn(), info: vi.fn() }
}));
vi.mock("@nucleum/shared-state/resources/edit-mode-finish", () => ({
  registerEditModeFinisher: () => () => undefined
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { error: vi.fn() }
}));
vi.mock("@21n/ui/actions/popover.action", () => ({
  popover: () => ({ update: () => undefined, destroy: () => undefined }),
  tooltip: () => ({ update: () => undefined, destroy: () => undefined })
}));

import SpaceTopBarTitle from "@nucleum/features/spaces/SpaceTopBarTitle.svelte";
import type { ActiveSpaceStore } from "@nucleum/features/spaces/space.store";

async function settle() {
  for (let index = 0; index < 5; index++) await tick();
}

function fakeSpace(isSaved: boolean) {
  const state = writable({
    id: "space:1",
    label: "Old name",
    isTitleEditing: true
  });
  const updateLabel = vi.fn(async (label: string) => {
    state.update((value) => ({ ...value, label }));
    if (!isSaved) state.update((value) => ({ ...value, label: "Old name" }));
    return isSaved;
  });
  return {
    store: {
      id: "space:1",
      subscribe: state.subscribe,
      setTitleEditing: (value: boolean) =>
        state.update((current) => ({ ...current, isTitleEditing: value })),
      updateLabel,
      updateAvatar: vi.fn()
    } as unknown as ActiveSpaceStore,
    updateLabel
  };
}

async function renameTo(store: ActiveSpaceStore, label: string) {
  const view = render(SpaceTopBarTitle, { props: { store } });
  await settle();
  const input = view.getByTestId("space-top-bar-title-input") as HTMLInputElement;
  await fireEvent.input(input, { target: { value: label } });
  await fireEvent.keyDown(input, { key: "Enter" });
  await settle();
  return view;
}

afterEach(() => cleanup());

describe("SpaceTopBarTitle renaming", () => {
  it("keeps the typed name in the field when the save fails", async () => {
    const space = fakeSpace(false);
    const view = await renameTo(space.store, "New name");
    expect(space.updateLabel).toHaveBeenCalledWith("New name");
    const input = view.queryByTestId(
      "space-top-bar-title-input"
    ) as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input!.value).toBe("New name");
  });

  it("closes the field when the save succeeds", async () => {
    const space = fakeSpace(true);
    const view = await renameTo(space.store, "New name");
    expect(space.updateLabel).toHaveBeenCalledWith("New name");
    expect(view.queryByTestId("space-top-bar-title-input")).toBeNull();
  });
});
