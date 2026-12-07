import { vi } from "vitest";

/** Stubs the browser APIs used to render and animate the command bar in tests. */
export function stubCommandBarBrowser() {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.animate = vi.fn(() => ({
    cancel: () => undefined,
    finished: Promise.resolve()
  })) as never;
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  }));
}
