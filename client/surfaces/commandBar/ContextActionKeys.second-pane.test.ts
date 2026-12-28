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

async function press(key: string) {
  return fireEvent.keyDown(document.body, { key });
}

function mountCollection() {
  const archiveNote = vi.fn();
  const archiveCollection = vi.fn();
  const starNote = vi.fn();
  const starCollection = vi.fn();
  const list = document.createElement("div");
  const note = list.appendChild(document.createElement("div"));
  note.dataset.id = "node:test-note";
  document.body.append(list);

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
            items: [
              { value: "archive", label: "Archive", callback: archiveNote },
              { value: "star", label: "Star", callback: starNote }
            ]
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

  return {
    list,
    note,
    archiveNote,
    archiveCollection,
    starNote,
    starCollection,
    cleanup() {
      navigation.destroy();
      keys.unmount();
      releaseActions();
      releasePane();
      releaseHost();
      clientRects.mockRestore();
      list.remove();
    }
  };
}

it("archives the highlighted note and gives letters back to its collection after Escape", async () => {
  const collection = mountCollection();
  const secondPane = document.body.appendChild(document.createElement("div"));
  secondPane.style.overflowY = "auto";
  Object.defineProperties(secondPane, {
    clientHeight: { value: 100 },
    scrollHeight: { value: 200 }
  });

  try {
    await press("ArrowDown");
    expect(collection.note.getAttribute("data-item-highlighted")).toBe("true");
    await fireEvent(
      secondPane,
      new MouseEvent("pointerdown", { bubbles: true })
    );

    await press("a");
    expect(collection.archiveNote).toHaveBeenCalledTimes(1);
    expect(collection.archiveCollection).not.toHaveBeenCalled();
    expect(await press("ArrowDown")).toBe(true);

    expect(await press("Escape")).toBe(false);
    expect(collection.note.hasAttribute("data-item-highlighted")).toBe(false);
    await press("s");
    expect(collection.starCollection).toHaveBeenCalledTimes(1);
  } finally {
    collection.cleanup();
    secondPane.remove();
  }
});

it("scrolls the highlight clear of a sticky title and routes letters by its visible edge", async () => {
  const { list, note, starNote, starCollection, cleanup } = mountCollection();
  const scrollport = document.body.appendChild(document.createElement("div"));
  const title = scrollport.appendChild(document.createElement("div"));
  const nextNote = list.appendChild(document.createElement("div"));
  scrollport.append(list);
  scrollport.style.overflowY = "auto";
  Object.defineProperty(scrollport, "clientHeight", { value: 160 });
  scrollport.getBoundingClientRect = () => new DOMRect(0, 0, 160, 160);
  title.setAttribute("data-item-navigation-sticky-title", "");
  title.getBoundingClientRect = () => new DOMRect(0, 0, 160, 48);
  note.getBoundingClientRect = () =>
    new DOMRect(0, 120 - scrollport.scrollTop, 100, 40);
  nextNote.dataset.id = "node:test-next-note";
  nextNote.getBoundingClientRect = () =>
    new DOMRect(0, 160 - scrollport.scrollTop, 100, 40);
  nextNote.scrollIntoView = vi.fn();
  const focus = document.activeElement;

  try {
    await press("ArrowDown");
    await press("ArrowDown");
    expect(nextNote.getAttribute("data-item-highlighted")).toBe("true");
    scrollport.scrollTop = 112;
    title.getBoundingClientRect = () =>
      new DOMRect(0, Math.min(0, 100 - scrollport.scrollTop), 160, 48);
    await press("ArrowUp");
    expect(note.getAttribute("data-item-highlighted")).toBe("true");
    expect(note.getBoundingClientRect().top).toBe(48);
    expect(document.activeElement).toBe(focus);
    await press("s");
    expect(starNote).toHaveBeenCalledTimes(1);
    expect(starCollection).not.toHaveBeenCalled();

    title.getBoundingClientRect = () => new DOMRect(0, 0, 160, 48);
    scrollport.scrollTop = 112;
    await press("s");
    expect(starNote).toHaveBeenCalledTimes(1);
    expect(starCollection).toHaveBeenCalledTimes(1);
    expect(note.getAttribute("data-item-highlighted")).toBe("true");

    scrollport.scrollTop = 111;
    await press("s");
    expect(starNote).toHaveBeenCalledTimes(2);
    expect(starCollection).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    scrollport.remove();
  }
});
