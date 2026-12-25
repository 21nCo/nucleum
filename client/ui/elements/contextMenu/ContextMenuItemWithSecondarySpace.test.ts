import { fireEvent, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  awaitSubmenuItem,
  deepActive,
  documentScope,
  expectEscapeReturnsToRow,
  openMenu,
  useSubmenuEnvironment
} from "@21n/ui/elements/contextMenu/tests/submenu-keyboard";

vi.mock("@21n/ui/elements/markdown/markdown.utils", () => ({
  renderMdAsHtml: (value: string) => value
}));

describe("Space on a closed context menu submenu", () => {
  useSubmenuEnvironment();

  const pageListener = vi.fn();
  beforeEach(() => {
    pageListener.mockClear();
    window.addEventListener("keydown", pageListener);
  });
  afterEach(() => window.removeEventListener("keydown", pageListener));

  /** Opens the submenu with Space, still held, and returns its first action. */
  async function holdSpaceOnRow() {
    const { root, row } = await openMenu(documentScope);
    expect(await fireEvent.keyDown(row, { key: " " })).toBe(false);
    const first = await awaitSubmenuItem(root);
    await waitFor(() => expect(deepActive()).toBe(first));
    return { root, row, first };
  }

  it("opens it with focus on its first action, and Escape returns to the row", async () => {
    const { root, row, first } = await holdSpaceOnRow();

    await fireEvent.keyUp(first, { key: " " });
    await expectEscapeReturnsToRow(root, row, first);
  });

  it("claims Space, so the page neither scrolls nor runs a shortcut", async () => {
    await holdSpaceOnRow();

    expect(pageListener).not.toHaveBeenCalled();
  });

  it("claims a held Space through its release after focus moved", async () => {
    const { first } = await holdSpaceOnRow();

    for (let press = 0; press < 2; press++)
      expect(await fireEvent.keyDown(first, { key: " ", repeat: true })).toBe(
        false
      );
    expect(await fireEvent.keyUp(first, { key: " " })).toBe(false);
    expect(pageListener).not.toHaveBeenCalled();
    expect(deepActive()).toBe(first);
  });

  it.each([
    ["after the release", true],
    ["when the release was never seen", false]
  ])("leaves the next Space press alone %s", async (_name, isReleased) => {
    const { first } = await holdSpaceOnRow();
    if (isReleased) await fireEvent.keyUp(first, { key: " " });

    expect(await fireEvent.keyDown(first, { key: " " })).toBe(true);
    expect(pageListener).toHaveBeenCalledTimes(1);
    expect(await fireEvent.keyUp(first, { key: " " })).toBe(true);
  });

  it("leaves other keys alone while Space is held", async () => {
    const { first } = await holdSpaceOnRow();

    await fireEvent.keyDown(first, { key: "a" });
    expect(pageListener).toHaveBeenCalledTimes(1);
  });

  it("leaves Enter to the browser's own click", async () => {
    const { root, row } = await openMenu(documentScope);

    expect(await fireEvent.keyDown(row, { key: "Enter" })).toBe(true);
    expect(root.querySelector("#secondary-popovers .popover")).toBeNull();
  });

  it.each([
    ["with a modifier", true, { shiftKey: true }],
    ["on a submenu that does not take focus", false, {}]
  ])("leaves Space alone %s", async (_name, isFocused, modifiers) => {
    const { root, row } = await openMenu(documentScope, isFocused);

    expect(await fireEvent.keyDown(row, { key: " ", ...modifiers })).toBe(true);
    expect(root.querySelector("#secondary-popovers .popover")).toBeNull();
  });
});
