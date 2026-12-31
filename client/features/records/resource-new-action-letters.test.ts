import "@tests/fixtures/match-media";
import "fake-indexeddb/auto";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within
} from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRawSnippet } from "svelte";
import { TimeScaleUnit } from "@21n/shared-utils/datetime/period.type";
import { Action } from "@nucleum/client/config/action.enum";
import { ActionType } from "@nucleum/client/config/action.type";
import { itemNavigation } from "@21n/ui/actions/itemNavigation.action";
import type { IContextMenu } from "@21n/ui/elements/contextMenu/context-menu.type";
import { PointronAction } from "@nucleum/client/config/focus-action.enum";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import {
  datafn,
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { AccessMode, ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import ClassicCalendarHeaderLeftOptions from "@nucleum/features/calendar/classic/ClassicCalendarHeaderLeftOptions.svelte";
import { resolveCollectionContextMenu } from "@nucleum/features/collections/collection.store";
import type { ICollection } from "@nucleum/features/collections/collection.type";
import Focus from "@nucleum/features/focus/Focus.svelte";
import { resolveObjectiveContextMenu } from "@nucleum/features/focus/goals/goal.store";
import type { IObjectiveThumb } from "@nucleum/features/focus/goals/goal.type";
import { resolveNodeContextMenu } from "@nucleum/features/memory/node/node.store";
import type { INode } from "@nucleum/features/memory/node/node.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { syncSingleKeyShortcutsEnabled } from "@nucleum/shared-state/preferences/single-key-shortcuts";
import { configureShortcutHost } from "@nucleum/shared-state/shortcuts/shortcut-host";
import { keyboardShortcuts } from "@nucleum/shared-state/shortcuts/shortcuts.store";
import { configureActionRenderer } from "@nucleum/shared-state/resources/action-renderer";
import {
  configureResourceActionHost,
  type ResourceActionHost
} from "@nucleum/shared-state/resources/resource-action-host";
import ShortcutRunner from "@nucleum/shell/shortcuts/ShortcutRunner.svelte";
import { contextActions } from "@nucleum/shell/topNav/contextZone/context-actions";
import { BASE_CONTEXT_ZONE_PANE } from "@nucleum/shell/topNav/contextZone/context-zone";
import CmdResults from "@nucleum/surfaces/commandBar/CmdResults.svelte";
import { stubCommandBarBrowser } from "@nucleum/surfaces/commandBar/CommandBar.test.browser";
import ContextActionKeys from "@nucleum/surfaces/commandBar/ContextActionKeys.svelte";
import ResourceThumbnailBase from "./ResourceThumbnailBase.svelte";
import { withResourceActionKeys } from "./resource-action-keys";
import { registerTitleRenamer } from "./title-rename";

const self = ResourceAccessPoint.SELF;
const note = {
  id: "node:test-note",
  label: "Note",
  contentType: NodeType.NODULAR_MARKDOWN
} as unknown as INode;
const image = {
  ...note,
  id: "node:test-image",
  contentType: NodeType.IMAGE
} as unknown as INode;
const objective = {
  id: "objective:test-child",
  label: "Child",
  parentId: "objective:test-parent"
} as unknown as IObjectiveThumb;
const collection = {
  id: "collection:test-source",
  label: "Source"
} as unknown as ICollection;
const noteMenu = (node: INode) =>
  resolveNodeContextMenu(node, self, { accessMode: AccessMode.PAGE });
const objectiveMenu = () => resolveObjectiveContextMenu(objective, self);
const release: (() => void)[] = [];

function listenOn(id: string, menu: IContextMenu) {
  release.push(
    contextActions.register(BASE_CONTEXT_ZONE_PANE, {
      id,
      resource: id.split(":")[0],
      resolve: () => withResourceActionKeys(menu)
    })
  );
  render(ContextActionKeys);
}

function itemKey(menu: IContextMenu, value: string) {
  return withResourceActionKeys(menu)
    .flatMap((group) => group.items ?? [])
    .find((item) => item.value === value)?.hotKey;
}

async function highlightNote(
  menuResolver: () => IContextMenu,
  accessPoint = ResourceAccessPoint.COLLECTION
) {
  const list = document.createElement("div");
  document.body.append(list);
  render(ResourceThumbnailBase, {
    target: list,
    props: { item: note, accessPoint, menuResolver }
  });
  const item = list.querySelector<HTMLElement>("[data-id]")!;
  const bounds = new DOMRect(0, 0, 100, 40);
  item.getBoundingClientRect = () => bounds;
  const visibleRects = () => [bounds] as unknown as DOMRectList;
  list.getClientRects = visibleRects;
  item.getClientRects = visibleRects;
  item.scrollIntoView = vi.fn();
  const navigation = itemNavigation(list, { itemSelector: "[data-id]" });
  release.push(() => navigation.destroy());

  await fireEvent.keyDown(document.body, { key: "ArrowDown" });
  expect(item.hasAttribute("data-item-highlighted")).toBe(true);
}

describe("letters for Rename, Move to, and Duplicate", () => {
  afterEach(() => {
    release
      .splice(0)
      .reverse()
      .forEach((stop) => stop());
    cleanup();
    document.body.replaceChildren();
    syncSingleKeyShortcutsEnabled(true);
  });

  it.each([
    ["note", note.id, () => noteMenu(note)],
    ["image", image.id, () => noteMenu(image)],
    ["objective", objective.id, objectiveMenu],
    [
      "collection",
      collection.id,
      () =>
        resolveCollectionContextMenu(collection, self, {
          accessMode: AccessMode.PAGE
        })
    ]
  ] as const)(
    "starts renaming the open %s with I",
    async (_name, id, resolve) => {
      const rename = vi.fn();
      release.push(registerTitleRenamer(id, rename));
      const menu = resolve();
      listenOn(id.toString(), menu);

      expect(itemKey(menu, "rename")).toBe("i");
      await fireEvent.keyDown(document.body, { key: "i" });
      expect(rename).toHaveBeenCalledOnce();
    }
  );

  it.each([
    [
      "node",
      note.id,
      note.label,
      { contentType: note.contentType },
      () => noteMenu(note)
    ],
    [
      "objective",
      objective.id,
      objective.label,
      { parentId: objective.parentId },
      objectiveMenu
    ]
  ] as const)(
    "copies the open %s with D",
    async (table, id, label, fields, resolve) => {
      await initializeNucleumDatafn({
        product: Product.NUCLEUM,
        account: {
          dataMode: UserDataMode.LOCAL,
          userId: "test-action-letters"
        },
        dapId: "test-device",
        env: `test-${crypto.randomUUID()}`
      });
      try {
        const records = datafn.table(table);
        assertDatafnMutationSucceeded(
          await records.mutate({
            operation: "insert",
            id,
            record: { label, ...fields }
          })
        );
        const menu = resolve();
        listenOn(id.toString(), menu);

        expect(itemKey(menu, "duplicate")).toBe("d");
        await fireEvent.keyDown(document.body, { key: "d" });
        await waitFor(async () => {
          const copies = await records.query({
            filters: { label: `${label} (copy)` }
          });
          expect(copies.data).toHaveLength(1);
        });
      } finally {
        await destroyNucleumDatafn();
      }
    }
  );

  it("opens the move picker only for the highlighted collection item", async () => {
    const runAction = vi.fn();
    configureCommandHost({
      runAction,
      resolveAction: vi.fn(() => null),
      runResourceAction: vi.fn()
    });
    const requestMove = vi.fn();
    configureResourceActionHost({
      requestMove
    } as unknown as ResourceActionHost);
    const menu = objectiveMenu();
    listenOn(objective.id.toString(), menu);

    expect(itemKey(menu, "move")).toBeUndefined();
    await fireEvent.keyDown(document.body, { key: "m" });
    expect(runAction).not.toHaveBeenCalled();
    expect(requestMove).not.toHaveBeenCalled();

    const accessPoint = ResourceAccessPoint.COLLECTION;
    const resolve = () =>
      resolveNodeContextMenu(note, accessPoint, {
        accessPointId: collection.id
      });
    expect(itemKey(resolve(), "moveTo")).toBe("m");
    await highlightNote(resolve, accessPoint);
    await fireEvent.keyDown(document.body, { key: "m" });
    expect(requestMove).toHaveBeenCalledExactlyOnceWith({
      item: { id: note.id },
      collectionId: collection.id
    });
  });

  it("gives the active Calendar scale D and M even with a note highlighted", async () => {
    const duplicate = vi.fn();
    const selectScale = vi.fn();
    configureShortcutHost({ defaults: {}, configurableActions: () => [] });
    render(ContextActionKeys);
    render(ClassicCalendarHeaderLeftOptions, {
      props: { isScopeHidden: true, onScaleSelection: selectScale }
    });
    await highlightNote(
      () => [
        {
          group: "actions",
          items: [{ value: "duplicate", callback: duplicate }]
        }
      ],
      ResourceAccessPoint.BROWSER
    );

    await fireEvent.keyDown(document.body, { key: "d" });
    expect(selectScale).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ detail: TimeScaleUnit.DAY })
    );
    await fireEvent.keyDown(document.body, { key: "m" });
    expect(selectScale).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ detail: TimeScaleUnit.MONTH })
    );
    expect(duplicate).not.toHaveBeenCalled();
  });

  it.each(["d", "m"])(
    "runs the saved shortcut for %s without changing the Calendar scale",
    async (key) => {
      const runAction = vi.fn();
      const selectScale = vi.fn();
      const duplicate = vi.fn();
      configureCommandHost({
        runAction,
        resolveAction: vi.fn((action) =>
          action === Action.SEARCH ? { action, type: ActionType.FUNCTION } : null
        ),
        runResourceAction: vi.fn()
      });
      configureShortcutHost({ defaults: {}, configurableActions: () => [] });
      const saved = vi
        .spyOn(keyboardShortcuts, "get")
        .mockReturnValue({ [Action.SEARCH]: { key } });
      release.push(() => saved.mockRestore());
      render(ClassicCalendarHeaderLeftOptions, {
        props: { isScopeHidden: true, onScaleSelection: selectScale }
      });
      render(ShortcutRunner);
      render(ContextActionKeys);
      await highlightNote(
        () => [
          {
            group: "actions",
            items: [{ value: "duplicate", callback: duplicate }]
          }
        ],
        ResourceAccessPoint.CALENDAR
      );

      await fireEvent.keyDown(document.body, { key });
      expect(runAction).toHaveBeenCalledExactlyOnceWith(Action.SEARCH);
      expect(selectScale).not.toHaveBeenCalled();
      expect(duplicate).not.toHaveBeenCalled();
    }
  );

  it("gives the Focus panel's M to Move to before a saved shortcut", async () => {
    const runAction = vi.fn();
    configureCommandHost({
      runAction,
      resolveAction: vi.fn((action) =>
        action === Action.SEARCH ? { action, type: ActionType.FUNCTION } : null
      ),
      runResourceAction: vi.fn()
    });
    configureShortcutHost({ defaults: {}, configurableActions: () => [] });
    const saved = vi
      .spyOn(keyboardShortcuts, "get")
      .mockReturnValue({ [Action.SEARCH]: { key: "m" } });
    release.push(() => saved.mockRestore());
    const requestMove = vi.fn();
    configureResourceActionHost({
      requestMove
    } as unknown as ResourceActionHost);
    configureActionRenderer(() => ({}));
    render(ShortcutRunner);
    render(ContextActionKeys);
    const empty = createRawSnippet(() => ({ render: () => "<span></span>" }));
    const focus = render(Focus, { props: { nonPadded: empty, right: empty } });

    let accessPointId: ICollection["id"] | undefined = collection.id;
    await highlightNote(() =>
      resolveNodeContextMenu(note, ResourceAccessPoint.COLLECTION, {
        accessPointId
      })
    );
    await fireEvent.keyDown(document.body, { key: "m" });
    expect(requestMove).toHaveBeenCalledExactlyOnceWith({
      item: { id: note.id },
      collectionId: collection.id
    });
    expect(runAction).not.toHaveBeenCalled();

    accessPointId = undefined;
    await fireEvent.keyDown(document.body, { key: "m" });
    expect(runAction).toHaveBeenCalledExactlyOnceWith(
      PointronAction.MANUAL_FOCUS_ENTRY
    );
    expect(requestMove).toHaveBeenCalledOnce();

    focus.unmount();
    accessPointId = collection.id;
    await fireEvent.keyDown(document.body, { key: "m" });
    expect(runAction).toHaveBeenCalledTimes(2);
    expect(runAction).toHaveBeenLastCalledWith(Action.SEARCH);
    expect(requestMove).toHaveBeenCalledOnce();
  });

  it("shows the manual log letter only when M is available to Focus", async () => {
    const runAction = vi.fn();
    configureCommandHost({
      runAction,
      resolveAction: vi.fn(() => null),
      runResourceAction: vi.fn()
    });
    const empty = createRawSnippet(() => ({ render: () => "<span></span>" }));
    configureActionRenderer(() => ({}));
    const screen = render(Focus, { props: { nonPadded: empty, right: empty } });
    const button = screen.getByRole("button", { name: /^Add manual log/i });
    const letter = within(button);
    expect(letter.getByText("M")).toBeVisible();

    await highlightNote(() =>
      resolveNodeContextMenu(note, ResourceAccessPoint.COLLECTION, {
        accessPointId: collection.id
      })
    );
    await waitFor(() => expect(letter.queryByText("M")).toBeNull());
    await fireEvent.click(button);
    expect(runAction).toHaveBeenCalledExactlyOnceWith(
      PointronAction.MANUAL_FOCUS_ENTRY
    );

    await highlightNote(() => []);
    await waitFor(() => expect(letter.getByText("M")).toBeVisible());
    await fireEvent.keyDown(document.body, { key: "Escape" });
    expect(letter.getByText("M")).toBeVisible();
  });

  it.each(["i", "m", "d"])(
    "leaves an absent %s key available without running the open resource's action",
    async (key) => {
      const callback = vi.fn();
      listenOn(note.id.toString(), [
        { group: "edit", items: [{ value: "action", hotKey: key, callback }] }
      ]);
      await highlightNote(() => []);

      expect(await fireEvent.keyDown(document.body, { key })).toBe(true);
      expect(callback).not.toHaveBeenCalled();
    }
  );

  it("preserves explicit keys and opt-outs", () => {
    const menu = [
      {
        group: "edit",
        items: [
          { value: "rename", hotKey: "x" },
          { value: "duplicate", hotKey: undefined }
        ]
      }
    ];
    expect(itemKey(menu, "rename")).toBe("x");
    expect(itemKey(menu, "duplicate")).toBeUndefined();
  });

  it.each([
    { value: "rename", label: "Rename", search: "ren", key: "I", shown: false },
    {
      value: "moveTo",
      label: "Move to...",
      search: "move",
      key: "M",
      shown: false
    },
    {
      value: "duplicate",
      label: "Duplicate",
      search: "dup",
      key: "D",
      shown: false
    },
    { value: "star", label: "Star", search: "sta", key: "S", shown: true }
  ])(
    "filters to $label and shows its hint only as allowed",
    async ({ value, label, search, key, shown }) => {
      stubCommandBarBrowser();
      const callback = vi.fn(async () => undefined);
      listenOn(note.id.toString(), [
        { group: "edit", items: [{ value, label, callback }] }
      ]);
      const view = render(CmdResults);
      const hint = { name: `Press ${key} on the page` };

      expect(view.getByRole("img", hint)).toBeTruthy();
      await view.rerender({ search });
      expect(Boolean(view.queryByRole("img", hint))).toBe(shown);
      await fireEvent.click(view.getByText(label, { exact: true }));
      expect(callback).toHaveBeenCalledOnce();
      await view.rerender({ search: "" });
      expect(view.getByRole("img", hint)).toBeTruthy();
    }
  );

  it("ignores I while typing and hides its hint when shortcuts are off", async () => {
    const rename = vi.fn();
    release.push(registerTitleRenamer(note.id, rename));
    const menu = noteMenu(note);
    listenOn(note.id.toString(), menu);
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    await fireEvent.keyDown(input, { key: "i" });
    expect(rename).not.toHaveBeenCalled();

    input.blur();
    syncSingleKeyShortcutsEnabled(false);
    expect(itemKey(menu, "rename")).toBeUndefined();
    expect(itemKey(menu, "duplicate")).toBeUndefined();
    await fireEvent.keyDown(document.body, { key: "i" });
    expect(rename).not.toHaveBeenCalled();
  });
});
