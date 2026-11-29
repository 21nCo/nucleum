import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import SpaceHeader from "@nucleum/features/spaces/SpaceHeader.svelte";
import { SpaceView } from "@nucleum/features/spaces/space.type";
import type { ActiveSpaceStore } from "@nucleum/features/spaces/space.store";

vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
});

function fakeSpace(id: string, label: string) {
  const state = writable({ id, label, isTitleEditing: false });
  const updateLabel = vi.fn((next: string) =>
    state.update((value) => ({ ...value, label: next }))
  );
  return {
    store: {
      subscribe: state.subscribe,
      setTitleEditing: (value: boolean) =>
        state.update((current) => ({ ...current, isTitleEditing: value })),
      setEditMode: () => undefined,
      updateLabel
    } as unknown as ActiveSpaceStore,
    updateLabel
  };
}

async function settle() {
  for (let index = 0; index < 5; index++) await tick();
}

afterEach(() => cleanup());

describe("SpaceHeader in the compact layout", () => {
  it("keeps a focused sub space's new name saved from the top bar", async () => {
    const root = fakeSpace("space:root", "Root");
    const sub = fakeSpace("space:sub", "Old name");
    render(SpaceHeader, {
      props: {
        store: sub.store,
        titleStore: root.store,
        parentLabel: "Root",
        view: SpaceView.SIDENAV,
        isCompact: true,
        onBack: () => undefined,
        onTogglePin: () => undefined,
        onViewChange: () => undefined
      }
    });
    await settle();

    sub.store.setTitleEditing(true);
    await settle();
    sub.updateLabel("New name");
    sub.store.setTitleEditing(false);
    await settle();

    expect(sub.updateLabel.mock.calls).toEqual([["New name"]]);
    expect(root.updateLabel).not.toHaveBeenCalled();
  });

  it("saves a name typed in the full header when the header turns compact mid-rename", async () => {
    const sub = fakeSpace("space:sub", "Old name");
    const props = {
      store: sub.store,
      parentLabel: "Root",
      view: SpaceView.SIDENAV,
      isCompact: false,
      onBack: () => undefined,
      onTogglePin: () => undefined,
      onViewChange: () => undefined
    };
    const view = render(SpaceHeader, { props });
    await settle();
    sub.store.setTitleEditing(true);
    await settle();
    await fireEvent.input(view.getByTestId("space-title-input"), {
      target: { value: "Typed name" }
    });
    await settle();

    await view.rerender({ ...props, isCompact: true });
    await settle();
    expect(sub.updateLabel.mock.calls).toEqual([["Typed name"]]);
  });
});
