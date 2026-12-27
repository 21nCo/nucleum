import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Product } from "@nucleum/client/config/product.type";
import SpaceHeader from "@nucleum/features/spaces/SpaceHeader.svelte";
import SpaceNavItem from "@nucleum/features/spaces/SpaceNavItem.svelte";
import { SpaceNavItemType, SpaceView } from "@nucleum/features/spaces/space.type";
import type { ActiveSpaceStore } from "@nucleum/features/spaces/space.store";
import {
  item,
  navFor,
  pageId
} from "@nucleum/features/spaces/space-nav-item.test.setup";
import SpaceWallCard from "@nucleum/features/spaces/wall/SpaceWallCard.svelte";
import SpaceWallGroup from "@nucleum/features/spaces/wall/SpaceWallGroup.svelte";

vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
});
vi.mock("@nucleum/datafn/datafn.store", async () =>
  (
    await import("@nucleum/features/spaces/space-nav-item.test.setup")
  ).createSpaceNavItemDatafnStub()
);
vi.mock("@nucleum/features/spaces/wall/SpaceWallGrid.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/collections/thumbnail/CollectionThumbnail.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/focus/goals/thumbnail/GoalThumbnail.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/memory/node/thumbnail/NodeThumbnail.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/spaces/thumbnail/SpaceThumbnail.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/spaces/wall/SpaceWallPageCard.svelte", () => ({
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

  it("saves as the field loses focus, before the press that took it acts", async () => {
    const { input, save } = await open();
    await fireEvent.input(input, { target: { value: "New" } });
    input.blur();
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.lastCall?.at(-1)).toBe("New");
  });

  it("stays open and unsaved when Escape belongs to an input method", async () => {
    const { input, save } = await open();
    await fireEvent.input(input, { target: { value: "New" } });
    await fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    await fireEvent.keyUp(input, { key: "Escape", keyCode: 27 });
    expect(document.activeElement).toBe(input);
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps the focus when its border or padding is pressed", async () => {
    const { input, save } = await open();
    expect(input.closest("button")).toBeNull();
    const isDefaultKept = await fireEvent.mouseDown(input.parentElement!);
    expect(isDefaultKept).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(save).not.toHaveBeenCalled();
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

it("drops the status hint of a mounted row once the status clears", async () => {
  delete (window as unknown as Record<string, unknown>).ontouchstart;
  const nav = navFor(Product.NUCLEUM);
  const target = nav.targets[pageId];
  const withTarget = (patch: Record<string, unknown>) => ({
    item,
    nav: { ...nav, targets: { [pageId]: { ...target, ...patch } } }
  });
  const view = render(SpaceNavItem, { props: withTarget({ trashedAt: 1 }) });
  const row = view.container.querySelector('[data-role="space-item-main"]')!;
  await fireEvent.mouseEnter(row);
  expect(document.querySelector(".tooltip")?.textContent).toContain("In trash");
  await view.rerender(withTarget({ trashedAt: undefined }));
  expect(view.queryByText("In trash")).toBeNull();
  expect(document.querySelector(".tooltip")).toBeNull();
});

it("shows the trash hint when a trashed wall card is pointed at", async () => {
  delete (window as unknown as Record<string, unknown>).ontouchstart;
  const nav = navFor(Product.NUCLEUM);
  const target = { ...nav.targets[pageId], trashedAt: 1 };
  const view = render(SpaceWallCard, {
    props: {
      item,
      wall: { ...nav, targets: { [pageId]: target } } as never
    }
  });
  await fireEvent.mouseEnter(view.getByRole("button", { name: /In trash$/ }));
  expect(document.querySelector(".tooltip")?.textContent).toContain("In trash");
});

it("removes a wall card in edit mode without opening it", async () => {
  delete (window as unknown as Record<string, unknown>).ontouchstart;
  const onDelete = vi.fn();
  const onOpen = vi.fn();
  const view = render(SpaceWallCard, {
    props: {
      item,
      wall: {
        ...navFor(Product.NUCLEUM),
        isEditMode: true,
        onDelete,
        onOpen
      } as never
    }
  });
  const remove = view.getByRole("button", { name: "Remove Page" });
  await fireEvent.mouseEnter(remove);
  expect(document.querySelector(".tooltip")?.textContent).toContain(
    "Remove from space"
  );
  await fireEvent.click(remove);
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(item, "Page");
  expect(onOpen).not.toHaveBeenCalled();
});
