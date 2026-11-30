import { describe, expect, it } from "vitest";
import {
  isResourceInContextZone,
  resolveContextZoneHostEntry
} from "./context-zone";

const wide = { isPortrait: false, isConstrainedWidth: false };

describe("isResourceInContextZone", () => {
  it("moves a page or split into the zone when a top bar hosts it", () => {
    expect(isResourceInContextZone(true, wide, "page")).toBe(true);
    expect(isResourceInContextZone(true, wide, "beside")).toBe(true);
  });

  it("keeps the resource in its page otherwise", () => {
    expect(isResourceInContextZone(false, wide, "page")).toBe(false);
    expect(
      isResourceInContextZone(
        true,
        { isPortrait: true, isConstrainedWidth: false },
        "page"
      )
    ).toBe(false);
    expect(
      isResourceInContextZone(
        true,
        { isPortrait: false, isConstrainedWidth: true },
        "page"
      )
    ).toBe(false);
    expect(isResourceInContextZone(true, wide, undefined)).toBe(false);
    expect(isResourceInContextZone(true, wide, "sheet")).toBe(false);
  });
});

describe("in-place resources", () => {
  it("moves an item opened inside a space into the zone at full width", () => {
    expect(isResourceInContextZone(true, wide, undefined, true)).toBe(true);
    expect(
      isResourceInContextZone(
        true,
        { isPortrait: true, isConstrainedWidth: false },
        undefined,
        true
      )
    ).toBe(false);
  });
});

describe("resolveContextZoneHostEntry", () => {
  const pane = (id: string) => ({ id, layer: 0 }) as never;
  const space = { key: 1, pane: pane("a") };
  const other = { key: 2, pane: pane("b") };
  const item = { key: 3, pane: pane("a"), isNested: true };

  it("finds the newest earlier entry of the nested entry's pane", () => {
    expect(resolveContextZoneHostEntry([space, other, item], item)).toBe(space);
  });

  it("has no host for an entry that is not nested", () => {
    expect(resolveContextZoneHostEntry([space, other], other)).toBeUndefined();
  });
});
