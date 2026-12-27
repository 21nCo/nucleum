import "@tests/fixtures/match-media";

import { render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BASE_CONTEXT_ZONE_PANE,
  contextZone
} from "@nucleum/shell/topNav/contextZone/context-zone";
import { contextActions } from "@nucleum/shell/topNav/contextZone/context-actions";
import { itemNavigation } from "@21n/ui/actions/itemNavigation.action";
import { configureElementShortcutHost } from "@21n/ui/hosts/shortcut-host";
import { Resource } from "@nucleum/datafn/resource.enum";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { withResourceActionKeys } from "@nucleum/features/records/resource-action-keys";
import ResourceThumbnailBase from "@nucleum/features/records/ResourceThumbnailBase.svelte";
import {
  readSingleKeyShortcutsEnabled,
  syncSingleKeyShortcutsEnabled
} from "@nucleum/shared-state/preferences/single-key-shortcuts";
import { confirmationNotification } from "@nucleum/shared-state/notifications/notification.store";
import { bulkEditStore } from "@nucleum/shared-state/resources/bulkedit.store";
import { registerEditModeFinisher } from "@nucleum/shared-state/resources/edit-mode-finish";
import { configureShortcutHost } from "@nucleum/shared-state/shortcuts/shortcut-host";
import ContextActionKeys from "./ContextActionKeys.svelte";

const ITEM_ACTIONS = ["star", "archive", "delete", "addToCollection", "edit"];
const PAGE_ACTIONS = [...ITEM_ACTIONS, "link", "unlink"];

async function settle() {
  for (let index = 0; index < 5; index++) await tick();
}

async function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init
  });
  document.body.dispatchEvent(event);
  await settle();
  return event.defaultPrevented;
}

describe("letters on a highlighted list item", () => {
  let release: (() => void)[] = [];
  let ran: string[] = [];

  const menu = (id: string, values: string[]) => [
    {
      group: "all",
      items: values.map((value) => ({
        value,
        label: value,
        callback: async () => void ran.push(`${value} ${id}`)
      }))
    }
  ];

  /** Mounts a list of real thumbnails; `isNavigable` gives it the arrow keys. */
  function mountList(
    ids: string[],
    {
      isNavigable = true,
      accessPoint = ResourceAccessPoint.LIBRARY,
      itemSelector = "[id^='thumbnail-'][data-id]"
    } = {}
  ) {
    const list = document.createElement("div");
    document.body.append(list);
    for (const id of ids) {
      const item = render(ResourceThumbnailBase, {
        target: list,
        props: {
          item: { id, label: id },
          accessPoint,
          menuResolver: (record: { id: string }) =>
            menu(record.id, ITEM_ACTIONS)
        }
      } as never);
      release.push(() => item.unmount());
    }
    list
      .querySelectorAll<HTMLElement>("[id^='thumbnail-']")
      .forEach((element, index) => {
        element.getBoundingClientRect = () =>
          ({ top: index * 50, left: 0, width: 100, height: 40 }) as DOMRect;
      });
    if (isNavigable) {
      const action = itemNavigation(list, { itemSelector });
      release.push(() => action.destroy());
    }
    return list;
  }

  function openPage() {
    release.push(
      contextActions.register(BASE_CONTEXT_ZONE_PANE, {
        id: "node:page",
        resource: "node",
        resolve: () => withResourceActionKeys(menu("node:page", PAGE_ACTIONS))
      })
    );
    contextZone.activatePane(BASE_CONTEXT_ZONE_PANE.id);
  }

  function holdEdit(resourceId: string) {
    let finish: (saved: boolean) => void = () => undefined;
    const pending = new Promise<boolean>((resolve) => (finish = resolve));
    release.push(registerEditModeFinisher(resourceId, () => pending));
    return finish;
  }

  const hints = () =>
    Array.from(
      document.querySelectorAll("[data-testid='context-menu-item-hotkey']")
    ).map((element) => element.textContent?.trim());

  async function openItemMenu(list: HTMLElement) {
    list
      .querySelector("[id^='thumbnail-']")!
      .dispatchEvent(new CustomEvent("itemmenu"));
    await vi.waitFor(() =>
      expect(
        document.querySelector("[data-context-menu-item-id='star']")
      ).not.toBeNull()
    );
  }

  beforeEach(() => {
    ran = [];
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
      {}
    ] as unknown as DOMRectList);
    Element.prototype.scrollIntoView = vi.fn();
    configureShortcutHost({ defaults: {}, configurableActions: () => [] });
    configureElementShortcutHost({
      resolve: () => undefined,
      isSingleKeyEnabled: readSingleKeyShortcutsEnabled
    });
    release.push(contextZone.host());
    release.push(contextZone.registerPane(BASE_CONTEXT_ZONE_PANE));
    const keys = render(ContextActionKeys);
    release.push(() => keys.unmount());
  });

  afterEach(() => {
    release.reverse().forEach((undo) => undo());
    release = [];
    contextZone.releasePane(BASE_CONTEXT_ZONE_PANE.id);
    syncSingleKeyShortcutsEnabled(true);
    bulkEditStore.clear();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it.each([
    ["s", "star"],
    ["S", "star"],
    ["a", "archive"],
    ["c", "addToCollection"],
    ["e", "edit"]
  ])(
    "runs %s as %s once, on the item and not on the page",
    async (key, value) => {
      openPage();
      mountList(["node:a", "node:b"]);
      await press("ArrowDown");

      expect(await press(key)).toBe(true);
      expect(ran).toEqual([`${value} node:a`]);
    }
  );

  it("follows the highlight to the next item", async () => {
    mountList(["node:a", "node:b"]);
    await press("ArrowDown");
    await press("s");
    await press("ArrowDown");
    await press("s");
    expect(ran).toEqual(["star node:a", "star node:b"]);
  });

  it("marks only the highlighted item as current without moving focus", async () => {
    const list = mountList(["node:a", "node:b"]);
    const focus = document.activeElement;

    await press("ArrowDown");
    expect(
      list.querySelector('[aria-current="true"]')?.getAttribute("data-id")
    ).toBe("node:a");
    await press("ArrowDown");
    expect(list.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
    expect(
      list.querySelector('[aria-current="true"]')?.getAttribute("data-id")
    ).toBe("node:b");
    await press("Escape");
    expect(list.querySelector("[aria-current]")).toBeNull();
    expect(document.activeElement).toBe(focus);
  });

  it.each([
    [undefined, ["edit node:a"]],
    ["Escape", []],
    ["ArrowDown", []]
  ] as const)(
    "rechecks an ID-only highlight after saving with %s",
    async (key, expected) => {
      const list = mountList(["node:a", "node:b"], {
        itemSelector: "[id^='thumbnail-']"
      });
      list.querySelectorAll("[data-id]").forEach((item) => {
        item.removeAttribute("data-id");
      });
      const finish = holdEdit("node:a");
      await press("ArrowDown");
      expect(await press("e")).toBe(true);

      if (key) await press(key);
      finish(true);
      await settle();
      expect(ran).toEqual(expected);
    }
  );

  it("does not edit the open page once a highlight takes its letters during a save", async () => {
    openPage();
    mountList(["node:a"]);
    const finish = holdEdit("node:page");
    expect(await press("e")).toBe(true);

    await press("ArrowDown");
    finish(true);
    await settle();
    expect(ran).toEqual([]);
  });

  it("does not edit the highlighted item if its menu opens during a save", async () => {
    mountList(["node:a"]);
    const finish = holdEdit("node:a");
    await press("ArrowDown");
    expect(await press("e")).toBe(true);

    expect(await press(".")).toBe(true);
    await vi.waitFor(() =>
      expect(
        document.querySelector(".popover [data-context-menu-item-id='star']")
      ).not.toBeNull()
    );
    finish(true);
    await settle();
    expect(ran).toEqual([]);
  });

  it("does not edit the highlighted item if single-key shortcuts turn off during a save", async () => {
    mountList(["node:a"]);
    const finish = holdEdit("node:a");
    await press("ArrowDown");
    expect(await press("e")).toBe(true);

    syncSingleKeyShortcutsEnabled(false);
    finish(true);
    await settle();
    expect(ran).toEqual([]);
  });

  it("keeps letters on the shown item when another pane takes the arrow keys", async () => {
    openPage();
    const list = mountList(["node:a", "node:b"]);
    const pane = document.createElement("div");
    pane.style.overflowY = "auto";
    Object.defineProperties(pane, {
      clientHeight: { value: 100 },
      scrollHeight: { value: 200 }
    });
    document.body.append(pane);
    await press("ArrowDown");

    pane.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(await press("s")).toBe(true);
    expect(await press("ArrowDown")).toBe(false);
    expect(
      list.querySelector("[data-item-highlighted]")?.getAttribute("data-id")
    ).toBe("node:a");
    expect(ran).toEqual(["star node:a"]);
  });

  it("trashes the item only after the confirmation", async () => {
    const notify = vi
      .spyOn(confirmationNotification, "notify")
      .mockImplementation(() => undefined as never);
    openPage();
    mountList(["node:a"]);
    await press("ArrowDown");

    expect(await press("Backspace")).toBe(true);
    expect(ran).toEqual([]);
    expect(notify).toHaveBeenCalledTimes(1);
    const [{ title, confirmAction }] = notify.mock.calls[0] as never as [
      { title: string; confirmAction: { callback: () => Promise<unknown> } }
    ];
    expect(title).toBe("delete this node");
    await confirmAction.callback();
    expect(ran).toEqual(["delete node:a"]);
  });

  it("keeps a letter the item does not offer from the page", async () => {
    openPage();
    mountList(["node:a"]);
    await press("ArrowDown");

    expect(await press("l")).toBe(true);
    expect(await press("u")).toBe(true);
    expect(ran).toEqual([]);
  });

  it("keeps letters from the page on an item without a menu", async () => {
    openPage();
    mountList(["node:a"], { accessPoint: ResourceAccessPoint.PICKER });
    await press("ArrowDown");

    expect(await press("s")).toBe(true);
    expect(ran).toEqual([]);
  });

  it("leaves keys outside the letter map alone", async () => {
    mountList(["node:a"]);
    await press("ArrowDown");
    expect(await press("q")).toBe(false);
    expect(await press("s", { metaKey: true })).toBe(false);
    expect(ran).toEqual([]);
  });

  it("acts on the open resource before a highlight and after Escape clears it", async () => {
    openPage();
    mountList(["node:a"]);
    await press("s");
    await press("ArrowDown");
    await press("s");
    await press("Escape");
    await press("s");
    expect(ran).toEqual(["star node:page", "star node:a", "star node:page"]);
  });

  it("returns letters to the open resource after Escape in another scroll pane", async () => {
    openPage();
    const list = mountList(["node:a"]);
    const pane = document.createElement("div");
    pane.style.overflowY = "auto";
    Object.defineProperty(pane, "scrollHeight", { value: 200 });
    document.body.append(pane);
    await press("ArrowDown");
    pane.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));

    expect(await press("Escape")).toBe(true);
    expect(list.querySelector("[data-item-highlighted]")).toBeNull();
    expect(await press("ArrowDown")).toBe(false);
    expect(await press("s")).toBe(true);
    expect(ran).toEqual(["star node:page"]);
  });

  /** Makes an element a scroll area with the given client height and border. */
  function makeScrollArea(element: HTMLElement, height: number, border = 0) {
    element.style.overflowY = "auto";
    element.style.border = `${border}px solid`;
    Object.defineProperties(element, {
      clientTop: { value: border },
      clientHeight: { value: Math.round(height) },
      scrollHeight: { value: height * 2 }
    });
    element.getBoundingClientRect = () =>
      ({
        top: 0,
        left: 0,
        width: 100,
        height: height + 2 * border
      }) as DOMRect;
  }

  function mountPane() {
    const pane = document.createElement("div");
    makeScrollArea(pane, 100);
    document.body.append(pane);
    return pane;
  }

  function scrollItemTo(list: HTMLElement, id: string, top: number) {
    list.querySelector<HTMLElement>(
      `[data-id='${id}']`
    )!.getBoundingClientRect = () =>
      ({ top, left: 0, width: 100, height: 40 }) as DOMRect;
  }

  it.each([
    ["above", -60],
    ["below", 120]
  ])(
    "gives letters to the open resource while the highlight is scrolled %s the list's view",
    async (_, top) => {
      openPage();
      const list = mountList(["node:a", "node:b"]);
      makeScrollArea(list, 100);
      await press("ArrowDown");

      scrollItemTo(list, "node:a", top);
      await press("a");
      scrollItemTo(list, "node:a", 0);
      await press("a");
      expect(ran).toEqual(["archive node:page", "archive node:a"]);
    }
  );

  it("gives letters to the open resource when only the list's border overlaps the highlighted item", async () => {
    openPage();
    const list = mountList(["node:a", "node:b"]);
    makeScrollArea(list, 100, 1);
    await press("ArrowDown");

    scrollItemTo(list, "node:a", -39);
    await press("a");
    scrollItemTo(list, "node:a", 101);
    await press("a");
    scrollItemTo(list, "node:a", -38);
    await press("a");
    expect(ran).toEqual([
      "archive node:page",
      "archive node:page",
      "archive node:a"
    ]);
  });

  it("keeps letters on a highlight with a fractional overlap inside the scrollport", async () => {
    openPage();
    const list = mountList(["node:a"]);
    makeScrollArea(list, 100, 1);
    await press("ArrowDown");

    scrollItemTo(list, "node:a", -38.5);
    expect(await press("a")).toBe(true);
    expect(ran).toEqual(["archive node:a"]);
  });

  it("uses the fractional scrollport edge when the client height rounds up", async () => {
    openPage();
    const list = mountList(["node:a"]);
    makeScrollArea(list, 100.5);
    await press("ArrowDown");

    scrollItemTo(list, "node:a", 100.75);
    await press("a");
    scrollItemTo(list, "node:a", 100.25);
    await press("a");
    expect(ran).toEqual(["archive node:page", "archive node:a"]);
  });

  it.each([false, true])(
    "leaves Escape alone once the highlighted item left the list, with another scroll pane clicked: %s",
    async (isPaneClicked) => {
      openPage();
      const list = mountList(["node:a", "node:b"]);
      const pane = mountPane();
      await press("ArrowDown");
      list.querySelector("[data-id='node:a']")!.remove();
      await settle();
      if (isPaneClicked)
        pane.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));

      expect(await press("Escape")).toBe(false);
      await press("s");
      expect(ran).toEqual(["star node:page"]);
    }
  );

  it("leaves Escape to another scroll pane while the highlight is out of view", async () => {
    const list = mountList(["node:a", "node:b"]);
    makeScrollArea(list, 100);
    const pane = mountPane();
    await press("ArrowDown");
    scrollItemTo(list, "node:a", -60);
    pane.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));

    expect(await press("Escape")).toBe(false);
  });

  it("acts on the highlighted item only while others are selected", async () => {
    mountList(["node:a", "node:b"]);
    bulkEditStore.activate({
      resource: Resource.node,
      accessPoint: ResourceAccessPoint.LIBRARY
    });
    bulkEditStore.select(["node:b"]);
    await press("ArrowDown");
    await press("a");
    expect(ran).toEqual(["archive node:a"]);
  });

  it("does nothing while single-key shortcuts are off", async () => {
    openPage();
    mountList(["node:a"]);
    await press("ArrowDown");
    syncSingleKeyShortcutsEnabled(false);
    expect(await press("s")).toBe(false);
    expect(ran).toEqual([]);
  });

  it("shows the letters in the item menu", async () => {
    await openItemMenu(mountList(["node:a"]));
    expect(hints()).toEqual(["S", "A", "\u232B", "C", "E"]);
  });

  it("shows no letters while single-key shortcuts are off", async () => {
    syncSingleKeyShortcutsEnabled(false);
    await openItemMenu(mountList(["node:a"]));
    expect(hints()).toEqual([]);
  });

  it("shows no letters in a list the arrow keys do not reach", async () => {
    await openItemMenu(mountList(["node:a"], { isNavigable: false }));
    expect(hints()).toEqual([]);
  });
});
