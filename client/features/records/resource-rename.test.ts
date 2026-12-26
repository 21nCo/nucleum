import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { get, writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessMode, ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import type { IContextMenu } from "@21n/ui/elements/contextMenu/context-menu.type";
import type { INode } from "@nucleum/features/memory/node/node.type";
import type { IObjectiveThumb } from "@nucleum/features/focus/goals/goal.type";
import {
  CollectionType,
  type ICollection
} from "@nucleum/features/collections/collection.type";
import { resolveNodeContextMenu } from "@nucleum/features/memory/node/node.store";
import { resolveObjectiveContextMenu } from "@nucleum/features/focus/goals/goal.store";
import { resolveCollectionContextMenu } from "@nucleum/features/collections/collection.store";
import ContextZoneEditableTitle from "@nucleum/features/records/ContextZoneEditableTitle.svelte";
import {
  bodyTitleKey,
  observeBodyTitle
} from "@nucleum/features/records/identity/body-title-visibility";
import { withResourceActionKeys } from "@nucleum/features/records/resource-action-keys";

const PAGE = { accessMode: AccessMode.PAGE };

const note = (overrides: Record<string, unknown> = {}) =>
  ({
    id: "node:rename-example",
    label: "Example title",
    contentType: NodeType.NODULAR_MARKDOWN,
    ...overrides
  }) as unknown as INode;

const objective = () =>
  ({
    id: "objective:rename-example",
    label: "Example objective"
  }) as unknown as IObjectiveThumb;

const collection = (type?: CollectionType) =>
  ({
    id: "collection:rename-example",
    label: "Example collection",
    type
  }) as unknown as ICollection;

function renameIn(menu: IContextMenu) {
  return menu
    .find((group) => group.group === "edit")
    ?.items?.find((item) => item.value === "rename");
}

function hasRename(menu: IContextMenu) {
  return menu.some((group) =>
    group.items?.some((item) => item.value === "rename")
  );
}

describe("Rename in the menu of an open resource", () => {
  const nodeMenu = (overrides = {}, accessMode = AccessMode.PAGE) =>
    resolveNodeContextMenu(note(overrides), ResourceAccessPoint.SELF, {
      accessMode
    });

  it.each<[string, () => IContextMenu]>([
    ["a markdown note", () => nodeMenu()],
    ["a markdown note in a split", () => nodeMenu({}, AccessMode.BESIDE_BASE)],
    ["an image", () => nodeMenu({ contentType: NodeType.IMAGE })],
    [
      "an objective",
      () => resolveObjectiveContextMenu(objective(), ResourceAccessPoint.SELF)
    ],
    [
      "a collection",
      () =>
        resolveCollectionContextMenu(
          collection(),
          ResourceAccessPoint.SELF,
          PAGE
        )
    ],
    [
      "a typed collection",
      () =>
        resolveCollectionContextMenu(
          collection(CollectionType.TYPED),
          ResourceAccessPoint.SELF,
          PAGE
        )
    ]
  ])("is in the edit section of %s, without a letter", (_name, resolve) => {
    const item = renameIn(withResourceActionKeys(resolve()));
    expect(item).toMatchObject({ label: "Rename", icon: "edit" });
    expect(item?.hotKey).toBeUndefined();
  });

  it.each([
    ["locked", { isLocked: true }],
    ["in read mode", { isInReadOnlyMode: true }],
    ["archived", { isArchived: true }],
    ["in trash", { trashedAt: new Date(0) }]
  ])("is left out of a note or an image that is %s", (_name, state) => {
    expect(hasRename(nodeMenu(state))).toBe(false);
    expect(hasRename(nodeMenu({ ...state, contentType: NodeType.IMAGE }))).toBe(
      false
    );
  });

  it.each([
    ["locked", { isLocked: true }],
    ["archived", { isArchived: true }],
    ["in trash", { trashedAt: new Date(0) }]
  ])("is left out of an objective that is %s", (_name, state) => {
    const menu = resolveObjectiveContextMenu(
      { ...objective(), ...state } as unknown as IObjectiveThumb,
      ResourceAccessPoint.SELF
    );
    expect(hasRename(menu)).toBe(false);
  });

  it.each([
    ["archived", undefined, { isArchived: true }],
    ["in trash", undefined, { trashedAt: new Date(0) }],
    ["typed and archived", CollectionType.TYPED, { isArchived: true }],
    ["typed and in trash", CollectionType.TYPED, { trashedAt: new Date(0) }]
  ])("is left out of a collection that is %s", (_name, type, state) => {
    const menu = resolveCollectionContextMenu(
      { ...collection(type), ...state } as unknown as ICollection,
      ResourceAccessPoint.SELF,
      PAGE
    );
    expect(hasRename(menu)).toBe(false);
  });

  it("is left out of the menus of list items", () => {
    const point = ResourceAccessPoint.BROWSER;
    expect(hasRename(resolveNodeContextMenu(note(), point))).toBe(false);
    expect(hasRename(resolveObjectiveContextMenu(objective(), point))).toBe(
      false
    );
    expect(hasRename(resolveCollectionContextMenu(collection(), point))).toBe(
      false
    );
  });
});

describe("Rename puts the cursor in the visible title", () => {
  let scrollTo: (isInView: boolean) => void;

  beforeEach(() => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: unknown[]) => void) {
          scrollTo = (isIntersecting) => callback([{ isIntersecting }]);
        }
        observe() {}
        disconnect() {}
      }
    );
  });

  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  function showBodyTitle(paneId: string) {
    const block = document.createElement("div");
    block.innerHTML = '<div contenteditable tabindex="0">Example title</div>';
    document.body.append(block);
    const action = observeBodyTitle(
      block,
      bodyTitleKey(paneId, "node:rename-example")
    );
    return { field: block.firstElementChild as HTMLElement, action };
  }

  function showTopBarTitle(isReadOnly = false) {
    const state = writable({ label: "Example title", isInEditMode: false });
    const modify = vi.fn(async (value: { label: string }) =>
      state.update((current) => ({ ...current, ...value }))
    );
    const view = render(ContextZoneEditableTitle, {
      props: {
        store: {
          id: "node:rename-example" as unknown as IRecordId,
          subscribe: state.subscribe,
          modify,
          toggleEditMode: (isInEditMode: boolean) =>
            state.update((current) => ({ ...current, isInEditMode }))
        },
        label: "Example title",
        placeholder: "Enter title",
        inputLabel: "Title",
        renameLabel: "Rename",
        testId: "example-title",
        isReadOnly
      }
    });
    const input = () =>
      view.queryByTestId("example-title-input") as HTMLInputElement | null;
    return { state, modify, input };
  }

  function rename(paneId: string) {
    return renameIn(
      resolveNodeContextMenu(note(), ResourceAccessPoint.SELF, {
        ...PAGE,
        paneId
      })
    )?.callback?.();
  }

  it("is the body title of its own pane while that is in view", async () => {
    const page = showBodyTitle("example-page");
    const split = showBodyTitle("example-split");
    const { state } = showTopBarTitle();

    await rename("example-page");
    expect(document.activeElement).toBe(page.field);
    expect(document.getSelection()?.toString()).toBe("Example title");
    await rename("example-split");
    expect(document.activeElement).toBe(split.field);
    expect(get(state).isInEditMode).toBe(false);

    page.action.destroy();
    split.action.destroy();
  });

  it("is the top bar title once the body title is scrolled away, and Enter saves it", async () => {
    const { action } = showBodyTitle("example-page");
    const { state, modify, input } = showTopBarTitle();
    scrollTo(false);

    await rename("example-page");
    await waitFor(() => expect(document.activeElement).toBe(input()));
    expect(input()).not.toBeNull();

    await fireEvent.input(input()!, { target: { value: "New title" } });
    await fireEvent.keyDown(input()!, { key: "Enter" });
    await waitFor(() => expect(get(state).isInEditMode).toBe(false));
    expect(modify).toHaveBeenCalledExactlyOnceWith({ label: "New title" });

    action.destroy();
  });

  it("returns to a top bar title that is already open, keeping what was typed", async () => {
    const { input } = showTopBarTitle();
    await rename("example-page");
    await waitFor(() => expect(document.activeElement).toBe(input()));
    await fireEvent.input(input()!, { target: { value: "Half typed" } });
    input()!.blur();
    expect(document.activeElement).not.toBe(input());

    await rename("example-page");
    await waitFor(() => expect(document.activeElement).toBe(input()));
    expect(input()!.value).toBe("Half typed");
  });

  it("is the body title out of view when there is no top bar title", async () => {
    const { field, action } = showBodyTitle("example-page");
    scrollTo(false);
    await rename("example-page");
    expect(document.activeElement).toBe(field);
    action.destroy();
  });
});
