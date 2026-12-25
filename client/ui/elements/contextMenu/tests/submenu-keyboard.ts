import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, expect, vi } from "vitest";
import ContextMenu from "@21n/ui/elements/contextMenu/ContextMenu.svelte";
import ContextMenuAction from "@21n/ui/elements/contextMenu/ContextMenuAction.svelte";
import type { IContextMenuGroup } from "@21n/ui/elements/contextMenu/context-menu.type";

const recordMenu = (): IContextMenuGroup[] => [
  {
    group: "record",
    items: [
      { value: "star", label: "Star" },
      { value: "archive", label: "Archive" }
    ]
  }
];

/** A menu whose Actions row opens the record menu as its submenu. */
const actionsMenu =
  (isFocusedOnKeyboardOpen: boolean) => (): IContextMenuGroup[] => [
    {
      group: "main",
      items: [
        {
          value: "actions",
          label: "Actions",
          secondStepComponent: {
            isFocusedOnKeyboardOpen,
            component: ContextMenu,
            props: { menuResolver: recordMenu, heading: "Actions" }
          }
        }
      ]
    }
  ];

/** The document, or a shadow root that holds the menu's popover containers. */
export type Scope = { root: Document | ShadowRoot; target?: HTMLElement };

export function documentScope(): Scope {
  for (const id of ["popovers", "secondary-popovers"]) {
    const container = document.createElement("div");
    container.id = id;
    document.body.append(container);
  }
  return { root: document };
}

/** The deepest focused element, followed through open shadow roots. */
export function deepActive(): Element | null {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement)
    active = active.shadowRoot.activeElement;
  return active;
}

/** jsdom has no layout, so a shown layer reports no boxes and takes no keys. */
function giveShownLayersBoxes() {
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    {}
  ] as unknown as DOMRectList);
}

/** Stubs what the menus need from the browser, and clears it after each test. */
export function useSubmenuEnvironment() {
  beforeEach(() => {
    giveShownLayersBoxes();
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }))
    );
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}

/** Opens the menu and returns its Actions row and the root it renders in. */
export async function openMenu(
  makeScope: () => Scope,
  isFocusedOnKeyboardOpen = true
) {
  const { root, target } = makeScope();
  const { component } = render(ContextMenuAction, {
    ...(target ? { target } : {}),
    props: {
      id: "handoffTest",
      menuResolver: actionsMenu(isFocusedOnKeyboardOpen)
    }
  });
  expect(component.show()).toBe(true);
  const row = await waitFor(() => {
    const element = root.querySelector<HTMLElement>(
      '#popovers [data-context-menu-item-id="actions"]'
    );
    expect(element).not.toBeNull();
    return element as HTMLElement;
  });
  row.focus();
  expect(deepActive()).toBe(row);
  return { root, row };
}

/** Waits for the submenu to show and returns its first action. */
export async function awaitSubmenuItem(root: Document | ShadowRoot) {
  return waitFor(() => {
    const element = root.querySelector<HTMLElement>(
      '#secondary-popovers [data-context-menu-item-id="star"]'
    );
    expect(element).not.toBeNull();
    return element as HTMLElement;
  });
}

/** Presses Escape in the submenu and expects it to close onto the row. */
export async function expectEscapeReturnsToRow(
  root: Document | ShadowRoot,
  row: HTMLElement,
  first: HTMLElement
) {
  await fireEvent.keyDown(first, { key: "Escape" });
  await waitFor(() =>
    expect(root.querySelector("#secondary-popovers .popover")).toBeNull()
  );
  await waitFor(() => expect(deepActive()).toBe(row));
}
