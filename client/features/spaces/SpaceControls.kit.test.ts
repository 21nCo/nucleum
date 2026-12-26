import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Product } from "@nucleum/client/config/product.type";
import SpaceHeader from "@nucleum/features/spaces/SpaceHeader.svelte";
import { SpaceNavItemType, SpaceView } from "@nucleum/features/spaces/space.type";
import type { ActiveSpaceStore } from "@nucleum/features/spaces/space.store";
import { navFor } from "@nucleum/features/spaces/space-nav-item.test.setup";
import SpaceWallGroup from "@nucleum/features/spaces/wall/SpaceWallGroup.svelte";

vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
});
vi.mock("@nucleum/features/spaces/wall/SpaceWallGrid.svelte", () => ({
  default: () => {}
}));

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

/** Opens the full header's name field; `updateLabel` records what it saves. */
async function renameSpace() {
  const state = writable({ id: "space:a", label: "Old", isTitleEditing: true });
  const updateLabel = vi.fn();
  const onTogglePin = vi.fn();
  const view = render(SpaceHeader, {
    props: {
      store: {
        subscribe: state.subscribe,
        setTitleEditing: (isTitleEditing: boolean) =>
          state.update((value) => ({ ...value, isTitleEditing })),
        updateLabel
      } as unknown as ActiveSpaceStore,
      view: SpaceView.SIDENAV,
      isPinned: true,
      onTogglePin,
      onViewChange: () => undefined
    }
  });
  const input = view.getByRole("textbox", { name: "Space name" });
  await waitFor(() => expect(document.activeElement).toBe(input));
  return { view, input: input as HTMLInputElement, save: updateLabel, onTogglePin };
}

/** Shows an empty wall section in edit mode, with `wall` set on top. */
function renderSection(wall: Record<string, unknown>) {
  return render(SpaceWallGroup, {
    props: {
      group: {
        section: {
          id: "section-a",
          label: "Old",
          type: SpaceNavItemType.SECTION
        },
        resources: [],
        groups: []
      } as never,
      wall: {
        ...navFor(Product.NUCLEUM),
        isEditMode: true,
        ...wall
      } as never
    }
  });
}

/** Opens a wall section's name field; `onRename` records what it saves. */
async function renameSection() {
  const onRename = vi.fn();
  const view = renderSection({ editingSectionId: "section-a", onRename });
  const input = view.getByRole("textbox", { name: "Section name" });
  await waitFor(() => expect(document.activeElement).toBe(input));
  return { view, input: input as HTMLInputElement, save: onRename };
}

describe.each([
  { field: "space name", open: renameSpace },
  { field: "wall section name", open: renameSection }
])("$field field", ({ open }) => {
  it("opens focused with the old name selected", async () => {
    const { input } = await open();
    expect(input.value).toBe("Old");
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
  });

  it("saves on Enter, but not while text is being composed", async () => {
    const { input, save } = await open();
    await fireEvent.input(input, { target: { value: " New " } });
    await fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(save).not.toHaveBeenCalled();
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.lastCall?.at(-1)).toBe("New");
  });

  it("saves when the field loses focus", async () => {
    const { input, save } = await open();
    await fireEvent.input(input, { target: { value: "New" } });
    await fireEvent.blur(input);
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.lastCall?.at(-1)).toBe("New");
  });
});

it("drops a typed space name on Escape", async () => {
  const { view, input, save } = await renameSpace();
  await fireEvent.input(input, { target: { value: "New" } });
  vi.useFakeTimers();
  await fireEvent.keyDown(input, { key: "Escape" });
  expect(view.queryByRole("textbox")).toBeNull();
  vi.runAllTimers();
  expect(save).not.toHaveBeenCalled();
});

it("tells assistive technology whether the space is pinned", async () => {
  const { view, onTogglePin } = await renameSpace();
  const pin = view.getByRole("button", { name: "Pin to app menu", pressed: true });
  await fireEvent.click(pin);
  expect(onTogglePin).toHaveBeenCalledOnce();
});

it("describes what choosing a wall section title does", () => {
  const view = renderSection({ targetSectionId: "section-a" });
  const title = view.getByRole("button", {
    name: "Old",
    pressed: true,
    description: "Adding new items here"
  });
  expect(title).toBeTruthy();
});
