import { fireEvent, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import {
  awaitSubmenuItem,
  deepActive,
  documentScope,
  expectEscapeReturnsToRow,
  openMenu,
  useSubmenuEnvironment,
  type Scope
} from "@21n/ui/elements/contextMenu/tests/submenu-keyboard";

vi.mock("@21n/ui/elements/markdown/markdown.utils", () => ({
  renderMdAsHtml: (value: string) => value
}));

function shadowScope(): Scope {
  const host = document.createElement("div");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const target = document.createElement("div");
  shadow.append(target);
  for (const id of ["popovers", "secondary-popovers"]) {
    const container = document.createElement("div");
    container.id = id;
    shadow.append(container);
  }
  return { root: shadow, target };
}

describe("context menu submenu keyboard hand-off", () => {
  useSubmenuEnvironment();

  it("opens a closed submenu from the keyboard with focus in it, and returns to the row", async () => {
    const { root, row } = await openMenu(documentScope);

    await fireEvent.keyDown(row, { key: "ArrowRight" });
    const first = await awaitSubmenuItem(root);
    await waitFor(() => expect(deepActive()).toBe(first));

    await expectEscapeReturnsToRow(root, row, first);
  });

  it.each([
    ["the document", documentScope],
    ["a shadow root", shadowScope]
  ])(
    "moves focus into a submenu that hover shows, in %s, and returns to the row",
    async (_name, makeScope) => {
      const { root, row } = await openMenu(makeScope);

      await fireEvent.mouseEnter(row);
      const first = await awaitSubmenuItem(root);
      expect(deepActive()).toBe(row);

      await fireEvent.keyDown(row, { key: "ArrowRight" });
      await waitFor(() => expect(deepActive()).toBe(first));

      await expectEscapeReturnsToRow(root, row, first);
    }
  );
});
