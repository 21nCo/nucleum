import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ContextMenu from "@21n/ui/elements/contextMenu/ContextMenu.svelte";
import ContextMenuAction from "@21n/ui/elements/contextMenu/ContextMenuAction.svelte";
import type { IContextMenuGroup } from "@21n/ui/elements/contextMenu/context-menu.type";

vi.mock("@21n/ui/elements/markdown/markdown.utils", () => ({
  renderMdAsHtml: (value: string) => value
}));

const submenu = (): IContextMenuGroup[] => [
  {
    group: "record",
    items: [
      { value: "star", label: "Star" },
      { value: "archive", label: "Archive" }
    ]
  }
];

const menu = (isFocusedOnKeyboardOpen: boolean) => (): IContextMenuGroup[] => [
  {
    group: "main",
    items: [
      {
        value: "actions",
        label: "Actions",
        secondStepComponent: {
          isFocusedOnKeyboardOpen,
          component: ContextMenu,
          props: { menuResolver: submenu, heading: "Actions" }
        }
      }
    ]
  }
];

describe("Space on a closed context menu submenu", () => {
  beforeEach(() => {
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
      {}
    ] as unknown as DOMRectList);
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }))
    );
    for (const id of ["popovers", "secondary-popovers"]) {
      const container = document.createElement("div");
      container.id = id;
      document.body.append(container);
    }
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Opens the menu and returns its focused Actions row. */
  async function openMenu(isFocusedOnKeyboardOpen = true) {
    const { component } = render(ContextMenuAction, {
      props: { id: "spaceTest", menuResolver: menu(isFocusedOnKeyboardOpen) }
    });
    expect(component.show()).toBe(true);
    const row = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(
        '#popovers [data-context-menu-item-id="actions"]'
      );
      expect(element).not.toBeNull();
      return element as HTMLElement;
    });
    row.focus();
    return row;
  }

  const findStar = () =>
    document.querySelector<HTMLElement>(
      '#secondary-popovers [data-context-menu-item-id="star"]'
    );

  it("opens it with focus on its first action, and Escape returns to the row", async () => {
    const row = await openMenu();

    await fireEvent.keyDown(row, { key: " " });
    await waitFor(() => {
      expect(findStar()).not.toBeNull();
      expect(document.activeElement).toBe(findStar());
    });

    await fireEvent.keyDown(findStar() as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(findStar()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it("claims Space, so the page neither scrolls nor runs a shortcut", async () => {
    const row = await openMenu();
    const pageListener = vi.fn();
    window.addEventListener("keydown", pageListener);

    expect(await fireEvent.keyDown(row, { key: " " })).toBe(false);
    window.removeEventListener("keydown", pageListener);
    expect(pageListener).not.toHaveBeenCalled();
  });

  it("leaves Enter to the browser's own click", async () => {
    const row = await openMenu();

    expect(await fireEvent.keyDown(row, { key: "Enter" })).toBe(true);
    expect(findStar()).toBeNull();
  });

  it.each([
    ["with a modifier", true, { shiftKey: true }],
    ["on a submenu that does not take focus", false, {}]
  ])("leaves Space alone %s", async (_name, isFocused, modifiers) => {
    const row = await openMenu(isFocused);

    expect(await fireEvent.keyDown(row, { key: " ", ...modifiers })).toBe(true);
    expect(findStar()).toBeNull();
  });
});
