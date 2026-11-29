import { describe, expect, it } from "vitest";
import { isPageScrollKey } from "@nucleum/features/memory/markdown/toc-position";

function press(key: string, target: Element) {
  return { key, target };
}

describe("isPageScrollKey", () => {
  it("treats scrolling keys on the page as scrolling", () => {
    const page = document.createElement("div");
    for (const key of [" ", "PageDown", "PageUp", "ArrowDown", "Home", "End"]) {
      expect(isPageScrollKey(press(key, page))).toBe(true);
    }
  });

  it("ignores typing and caret keys in fields and editors", () => {
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    const block = editor.appendChild(document.createElement("span"));
    const input = document.createElement("input");
    expect(isPageScrollKey(press("ArrowDown", block))).toBe(false);
    expect(isPageScrollKey(press(" ", input))).toBe(false);
    expect(isPageScrollKey(press("a", document.createElement("div")))).toBe(
      false
    );
  });
});
