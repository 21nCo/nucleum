import { fireEvent, render } from "@testing-library/svelte";
import { expect, it, vi } from "vitest";
import { itemNavigation } from "@21n/ui/actions/itemNavigation.action";
import {
  itemActionsEvent,
  withResourceActionKeys,
  type ItemActionsRequest
} from "@nucleum/features/records/resource-action-keys";
import { contextActions } from "@nucleum/shell/topNav/contextZone/context-actions";
import {
  BASE_CONTEXT_ZONE_PANE,
  contextZone
} from "@nucleum/shell/topNav/contextZone/context-zone";
import ContextActionKeys from "./ContextActionKeys.svelte";

it("archives the highlighted note and gives letters back to its collection after Escape", async () => {
  const archiveNote = vi.fn();
  const archiveCollection = vi.fn();
  const starCollection = vi.fn();
  const list = document.createElement("div");
  const note = list.appendChild(document.createElement("div"));
  note.dataset.id = "node:test-note";
  const secondPane = document.createElement("div");
  secondPane.style.overflowY = "auto";
  Object.defineProperties(secondPane, {
    clientHeight: { value: 100 },
    scrollHeight: { value: 200 }
  });
  document.body.append(list, secondPane);

  const bounds = new DOMRect(0, 0, 100, 40);
  const clientRects = vi.spyOn(Element.prototype, "getClientRects");
  clientRects.mockReturnValue(Object.assign([bounds], { item: () => bounds }));
  note.getBoundingClientRect = () => bounds;
  note.scrollIntoView = vi.fn();
  note.addEventListener(itemActionsEvent, (event) => {
    (event as CustomEvent<ItemActionsRequest>).detail.actions = {
      id: "node:test-note",
      resource: "node",
      resolve: () =>
        withResourceActionKeys([
          {
            group: "note",
            items: [{ value: "archive", label: "Archive", callback: archiveNote }]
          }
        ])
    };
  });

  const releaseHost = contextZone.host();
  const releasePane = contextZone.registerPane(BASE_CONTEXT_ZONE_PANE);
  const releaseActions = contextActions.register(BASE_CONTEXT_ZONE_PANE, {
    id: "collection:test-collection",
    resource: "collection",
    resolve: () =>
      withResourceActionKeys([
        {
          group: "collection",
          items: [
            { value: "archive", label: "Archive", callback: archiveCollection },
            { value: "star", label: "Star", callback: starCollection }
          ]
        }
      ])
  });
  contextZone.activatePane(BASE_CONTEXT_ZONE_PANE.id);
  const keys = render(ContextActionKeys);
  const navigation = itemNavigation(list, { itemSelector: "[data-id]" });

  try {
    await fireEvent.keyDown(document.body, { key: "ArrowDown" });
    expect(note.getAttribute("data-item-highlighted")).toBe("true");
    await fireEvent(
      secondPane,
      new MouseEvent("pointerdown", { bubbles: true })
    );

    await fireEvent.keyDown(document.body, { key: "a" });
    expect(archiveNote).toHaveBeenCalledTimes(1);
    expect(archiveCollection).not.toHaveBeenCalled();
    expect(await fireEvent.keyDown(document.body, { key: "ArrowDown" })).toBe(
      true
    );

    expect(await fireEvent.keyDown(document.body, { key: "Escape" })).toBe(
      false
    );
    expect(note.hasAttribute("data-item-highlighted")).toBe(false);
    await fireEvent.keyDown(document.body, { key: "s" });
    expect(starCollection).toHaveBeenCalledTimes(1);
  } finally {
    navigation.destroy();
    keys.unmount();
    releaseActions();
    releasePane();
    releaseHost();
    clientRects.mockRestore();
    list.remove();
    secondPane.remove();
  }
});
