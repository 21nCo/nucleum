import { describe, expect, it } from "vitest";
import {
  holdSpaceReturn,
  isMaximizedNow,
  takeSpaceReturn
} from "@nucleum/features/spaces/space-maximize-return";

describe("space maximize return", () => {
  it("hands the maximized item back to its space once", () => {
    holdSpaceReturn("space:a", "item-1");
    expect(takeSpaceReturn("space:a")).toBe("item-1");
    expect(takeSpaceReturn("space:a")).toBeUndefined();
  });

  it("is dropped when another space is shown first", () => {
    holdSpaceReturn("space:a", "item-1");
    expect(takeSpaceReturn("space:b")).toBeUndefined();
    expect(takeSpaceReturn("space:a")).toBeUndefined();
  });

  it("tells whether a record is the maximized page now", () => {
    const before = window.location.href;
    window.history.replaceState(null, "", "/?page=node:1&max=1");
    expect(isMaximizedNow("node:1")).toBe(true);
    expect(isMaximizedNow("node:2")).toBe(false);
    window.history.replaceState(null, "", "/?page=node:1");
    expect(isMaximizedNow("node:1")).toBe(false);
    window.history.replaceState(null, "", before);
  });
});
