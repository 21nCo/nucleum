import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bodyTitleInView,
  bodyTitleKey,
  observeBodyTitle
} from "@nucleum/features/records/identity/body-title-visibility";

type ObserverCallback = (entries: { isIntersecting: boolean }[]) => void;

const observers: { element?: Element; callback: ObserverCallback }[] = [];

beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private entry: { element?: Element; callback: ObserverCallback };
      constructor(callback: ObserverCallback) {
        this.entry = { callback };
        observers.push(this.entry);
      }
      observe(element: Element) {
        this.entry.element = element;
      }
      disconnect() {}
    }
  );
});

afterEach(() => {
  observers.length = 0;
  vi.unstubAllGlobals();
});

function scroll(element: Element, isIntersecting: boolean) {
  observers
    .find((observer) => observer.element === element)!
    .callback([{ isIntersecting }]);
}

describe("body title visibility", () => {
  it("tracks one note open in two panes separately", () => {
    const page = document.createElement("div");
    const beside = document.createElement("div");
    const pageKey = bodyTitleKey("base", "node:1");
    const besideKey = bodyTitleKey("beside-base", "node:1");
    const pageAction = observeBodyTitle(page, pageKey);
    const besideAction = observeBodyTitle(beside, besideKey);

    scroll(page, false);
    expect(get(bodyTitleInView(pageKey))).toBe(false);
    expect(get(bodyTitleInView(besideKey))).toBe(true);

    besideAction.destroy();
    expect(get(bodyTitleInView(besideKey))).toBe(false);
    scroll(page, true);
    expect(get(bodyTitleInView(pageKey))).toBe(true);
    pageAction.destroy();
  });
});
