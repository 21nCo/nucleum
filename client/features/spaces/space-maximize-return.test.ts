import { afterEach, describe, expect, it } from "vitest";
import {
  holdSpaceReturn,
  isMaximizedNow,
  takeSpaceReturn
} from "@nucleum/features/spaces/space-maximize-return";

const start = window.location.href;

function goTo(url: string, index: number) {
  window.history.replaceState({ "sveltekit:history": index }, "", url);
}

afterEach(() => {
  window.history.replaceState(null, "", start);
});

describe("space maximize return", () => {
  it("hands the item back once, on the entry the maximized page was opened from", () => {
    goTo("/?page=node:1&max=1", 5);
    holdSpaceReturn({ spaceId: "space:a", itemId: "item-1" });
    goTo("/?page=space:a", 4);
    expect(takeSpaceReturn("space:a")).toEqual({
      spaceId: "space:a",
      itemId: "item-1",
      drilled: undefined
    });
    expect(takeSpaceReturn("space:a")).toBeUndefined();
  });

  it("keeps a record opened inside the item", () => {
    goTo("/?page=objective:2&max=1", 5);
    const drilled = {
      resourceId: "objective:2",
      resourceType: "objective"
    } as const;
    holdSpaceReturn({ spaceId: "space:a", itemId: "item-1", drilled });
    goTo("/?page=space:a", 4);
    expect(takeSpaceReturn("space:a")?.drilled).toEqual(drilled);
  });

  it("is dropped when the space is opened afresh after going elsewhere", () => {
    goTo("/?page=node:1&max=1", 5);
    holdSpaceReturn({ spaceId: "space:a", itemId: "item-1" });
    goTo("/?page=space:a", 7);
    expect(takeSpaceReturn("space:a")).toBeUndefined();
  });

  it("is dropped when another space is shown first", () => {
    goTo("/?page=node:1&max=1", 5);
    holdSpaceReturn({ spaceId: "space:a", itemId: "item-1" });
    goTo("/?page=space:b", 4);
    expect(takeSpaceReturn("space:b")).toBeUndefined();
    expect(takeSpaceReturn("space:a")).toBeUndefined();
  });

  it("tells whether a record is the maximized page now", () => {
    goTo("/?page=node:1&max=1", 1);
    expect(isMaximizedNow("node:1")).toBe(true);
    expect(isMaximizedNow("node:2")).toBe(false);
    goTo("/?page=node:1", 1);
    expect(isMaximizedNow("node:1")).toBe(false);
  });
});
