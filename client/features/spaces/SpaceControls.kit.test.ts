import "@tests/fixtures/match-media";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Product } from "@nucleum/client/config/product.type";
import SpaceHeader from "@nucleum/features/spaces/SpaceHeader.svelte";
import SpaceItemPicker from "@nucleum/features/spaces/SpaceItemPicker.svelte";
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

/** Stands in for the parts of a wall these tests do not look at. */
const emptyComponent = vi.hoisted(() => ({ default: () => {} }));

vi.mock("@nucleum/datafn/datafn.store", async () => {
  const { createSpaceNavItemDatafnStub, pageId: id } = await import(
    "@nucleum/features/spaces/space-nav-item.test.setup"
  );
  return {
    datafn: {
      ...createSpaceNavItemDatafnStub().datafn,
      space: { query: async () => ({ data: [] }) },
      search: async () => ({ results: [{ data: { id, label: "Page" } }] })
    }
  };
});
vi.mock("@nucleum/features/spaces/wall/SpaceWallGrid.svelte", () => emptyComponent);
vi.mock("@nucleum/features/collections/thumbnail/CollectionThumbnail.svelte", () => emptyComponent);
vi.mock("@nucleum/features/focus/goals/thumbnail/GoalThumbnail.svelte", () => emptyComponent);
vi.mock("@nucleum/features/memory/node/thumbnail/NodeThumbnail.svelte", () => emptyComponent);
vi.mock("@nucleum/features/spaces/thumbnail/SpaceThumbnail.svelte", () => emptyComponent);
vi.mock("@nucleum/features/spaces/wall/SpaceWallPageCard.svelte", () => emptyComponent);

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

/** Waits until the hint with `text` can be seen, not only until it exists. */
async function expectVisibleHint(text: string) {
  await waitFor(() => {
    const hint = document.querySelector<HTMLElement>(".tooltip");
    expect(hint?.textContent).toContain(text);
    expect(hint?.style.opacity).toBe("1");
  });
}

/** Opens the full header's name field; `save` and `cancel` record how it ends. */
async function renameSpace() {
  const state = writable({ id: "space:a", label: "Old", isTitleEditing: true });
  const updateLabel = vi.fn();
  const cancel = vi.fn();
  const onTogglePin = vi.fn();
  const view = render(SpaceHeader, {
    props: {
      store: {
        subscribe: state.subscribe,
        setTitleEditing: (isTitleEditing: boolean) => {
          if (!isTitleEditing) cancel();
          state.update((value) => ({ ...value, isTitleEditing }));
        },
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
  return { view, input: input as HTMLInputElement, save: updateLabel, cancel, onTogglePin };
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

/** Opens a wall section's name field; `save` and `cancel` record how it ends. */
async function renameSection() {
  const onRename = vi.fn();
  const onCancelEdit = vi.fn();
  const view = renderSection({ editingSectionId: "section-a", onRename, onCancelEdit });
  const input = view.getByRole("textbox", { name: "Section name" });
  await waitFor(() => expect(document.activeElement).toBe(input));
  return { view, input: input as HTMLInputElement, save: onRename, cancel: onCancelEdit };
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

  it("ignores a held Escape of an input method until it is pressed anew", async () => {
    const { input, save, cancel } = await open();
    await fireEvent.input(input, { target: { value: "New" } });
    await fireEvent.keyDown(input, { key: "Process", code: "Escape", keyCode: 229 });
    await fireEvent.keyDown(input, { key: "Escape", code: "Escape", repeat: true });
    await fireEvent.keyDown(input, { key: "Shift", code: "ShiftLeft" });
    await fireEvent.keyDown(input, { key: "Escape", code: "Escape", repeat: true });
    await fireEvent.keyUp(input, { key: "Escape", code: "Escape" });
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("New");
    expect(save).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    await fireEvent.keyDown(input, { key: "Escape", code: "Escape" });
    expect(cancel).toHaveBeenCalledOnce();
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

it("keeps a side nav rename open when Escape belongs to an input method", async () => {
  const onCancelEdit = vi.fn();
  const onRename = vi.fn();
  const section = {
    id: "section-a",
    label: "Old",
    type: SpaceNavItemType.SECTION
  } as const;
  const view = render(SpaceNavItem, {
    props: {
      item: section,
      nav: {
        ...navFor(Product.NUCLEUM),
        isEditMode: true,
        editingItemId: section.id,
        onCancelEdit,
        onRename
      }
    }
  });
  const input = view.getByRole("textbox") as HTMLInputElement;
  await waitFor(() => expect(document.activeElement).toBe(input));
  await fireEvent.input(input, { target: { value: "New" } });
  for (const key of ["Escape", "Process"]) {
    await fireEvent.keyDown(input, { key, code: "Escape", keyCode: 229 });
    await fireEvent.keyUp(input, { key: "Escape", code: "Escape" });
  }
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("New");
  expect(onCancelEdit).not.toHaveBeenCalled();
  expect(onRename).not.toHaveBeenCalled();
  await fireEvent.keyDown(input, { key: "Escape", code: "Escape" });
  await fireEvent.keyUp(input, { key: "Escape", code: "Escape" });
  expect(onCancelEdit).toHaveBeenCalledOnce();
  expect(onRename).not.toHaveBeenCalled();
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

it("describes the same wall section apart in two open walls", () => {
  const target = renderSection({ targetSectionId: "section-a" });
  const other = renderSection({ targetSectionId: null });
  const find = (view: typeof target, description: string) =>
    within(view.container).getByRole("button", { name: "Old", description });
  const ids = [
    find(target, "Adding new items here"),
    find(other, "Add new items here")
  ].map((title) => title.getAttribute("aria-describedby"));
  expect(new Set(ids).size).toBe(2);
});

it("drops the hint of a picker result once it can be chosen", async () => {
  const props = {
    product: Product.NUCLEUM,
    currentSpaceId: "space:a",
    focusChain: [],
    onSelect: () => undefined
  };
  const view = render(SpaceItemPicker, { props: { ...props, items: [item] } });
  await fireEvent.input(view.getByRole("textbox"), { target: { value: "Page" } });
  const result = await view.findByTestId("space-picker-result");
  await fireEvent.mouseEnter(result.closest("li")!);
  await expectVisibleHint("Already in this space");
  await view.rerender({ ...props, items: [] });
  expect((result as HTMLButtonElement).disabled).toBe(false);
  expect(document.querySelector(".tooltip")).toBeNull();
});

it("shows a hint to a mouse, not to a finger, in a browser with touch", async () => {
  const ownTouchStart = Object.getOwnPropertyDescriptor(window, "ontouchstart");
  Object.defineProperty(window, "ontouchstart", {
    value: null,
    configurable: true
  });
  try {
    const { view, input } = await renameSpace();
    await fireEvent.keyDown(input, { key: "Escape" });
    const title = view.getByRole("button", { name: "Rename Old" });
    const enter = async (pointerType: string) => {
      const event = new Event("pointerenter");
      Object.defineProperty(event, "pointerType", { value: pointerType });
      await fireEvent(title, event);
      await fireEvent.mouseEnter(title);
    };
    await enter("touch");
    expect(document.querySelector(".tooltip")).toBeNull();
    await enter("mouse");
    await expectVisibleHint("Rename");
  } finally {
    if (ownTouchStart) {
      Object.defineProperty(window, "ontouchstart", ownTouchStart);
    } else {
      delete (window as unknown as Record<string, unknown>).ontouchstart;
    }
  }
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
  await expectVisibleHint("In trash");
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
  const remove = view.getByRole("button", {
    name: "Remove Page",
    description: "Remove from space"
  });
  await fireEvent.mouseEnter(remove);
  expect(document.querySelector(".tooltip")?.textContent).toContain(
    "Remove from space"
  );
  await fireEvent.click(remove);
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(item, "Page");
  expect(onOpen).not.toHaveBeenCalled();
});
