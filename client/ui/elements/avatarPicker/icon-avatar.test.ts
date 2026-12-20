import { describe, expect, it } from "vitest";

import catalog from "./phosphor/catalog.json";
import { LEGACY_MATERIAL_ICONS } from "./legacy-material-icons";
import { legacyMaterialCode, resolveIconAvatar } from "./icon-avatar";
import { PHOSPHOR_ICON_SET } from "./phosphor-data";
import { loadPhosphorBody } from "./phosphor-icons";

/**
 * Every icon code stored in the local database's records, preferences and
 * note bodies when the picker moved to Phosphor (no seed data has icons).
 */
const STORED_LOCAL_CODES = [
  "E04B", "E105", "E13B", "E244", "E2C7", "E566", "E5C3", "E5FA", "E6D3",
  "E798", "E839", "E86E", "E88E", "E893", "E8CC", "E90F", "E91B", "E943",
  "E949", "EA0B", "EA19", "EB8B", "EBA5", "EBFF", "EFEF", "F048", "F083",
  "F0BE", "F0D3", "F182", "F53C", "F5E4"
];

const catalogNames = new Set(catalog.icons.map(([name]) => name as string));

describe("resolveIconAvatar", () => {
  it("draws a Phosphor pick by its name", () => {
    expect(
      resolveIconAvatar({ type: "ICON", set: PHOSPHOR_ICON_SET, name: "book-open" })
    ).toEqual({ kind: "phosphor", name: "book-open" });
  });

  it("maps a stored Material code point to its Phosphor icon", () => {
    expect(resolveIconAvatar({ type: "ICON", code: "&#XEA19" })).toEqual({
      kind: "phosphor",
      name: "book-open"
    });
    expect(resolveIconAvatar({ type: "ICON", code: "&#59534" })).toEqual({
      kind: "phosphor",
      name: "info"
    });
  });

  it("maps a stored Material ligature name to its Phosphor icon", () => {
    expect(resolveIconAvatar({ type: "ICON", code: "water_drop" })).toEqual({
      kind: "phosphor",
      name: "drop"
    });
  });

  it("keeps an unmapped Material icon as font text", () => {
    expect(resolveIconAvatar({ type: "ICON", code: "&#XE56B" })).toEqual({
      kind: "material",
      text: String.fromCodePoint(0xE56B)
    });
  });

  it("ignores names that are not Phosphor names and codes that are not icons", () => {
    expect(
      resolveIconAvatar({ type: "ICON", set: PHOSPHOR_ICON_SET, name: "<b>x</b>" })
    ).toBeUndefined();
    expect(resolveIconAvatar({ type: "ICON", code: "<img src=x>" })).toBeUndefined();
    expect(resolveIconAvatar(undefined)).toBeUndefined();
  });

  it("ignores a stale Phosphor set left beside a newer Material code", () => {
    expect(
      resolveIconAvatar({ type: "ICON", set: PHOSPHOR_ICON_SET, name: "home", code: "&#XE88A" })
    ).toEqual({ kind: "material", text: String.fromCodePoint(0xe88a) });
    expect(
      resolveIconAvatar({ type: "ICON", set: PHOSPHOR_ICON_SET, name: "rocket", code: "&#XEA19" })
    ).toEqual({ kind: "phosphor", name: "book-open" });
  });

  it("trusts a Phosphor pick whose code is its own legacy code or null", () => {
    expect(
      resolveIconAvatar({ type: "ICON", set: PHOSPHOR_ICON_SET, name: "rocket", code: "&#XEBA5" })
    ).toEqual({ kind: "phosphor", name: "rocket" });
    expect(
      resolveIconAvatar({ type: "ICON", set: PHOSPHOR_ICON_SET, name: "acorn", code: null })
    ).toEqual({ kind: "phosphor", name: "acorn" });
  });

  it("falls back to the stored code when a Phosphor name is invalid", () => {
    expect(
      resolveIconAvatar({ type: "ICON", set: PHOSPHOR_ICON_SET, name: "Bad Name", code: "&#XE88E" })
    ).toEqual({ kind: "phosphor", name: "info" });
  });
});

describe("legacy Material map", () => {
  it("maps every icon stored in local data", () => {
    for (const code of STORED_LOCAL_CODES) {
      expect(resolveIconAvatar({ type: "ICON", code: `&#X${code}` })?.kind, code).toBe(
        "phosphor"
      );
    }
  });

  it("only points at icons the picker set has, and each code point once", () => {
    const codePoints = new Set<string>();
    for (const [phosphor, codePoint, ...names] of LEGACY_MATERIAL_ICONS) {
      expect(catalogNames.has(phosphor), phosphor).toBe(true);
      expect(codePoints.has(codePoint), codePoint).toBe(false);
      expect(names.length).toBeGreaterThan(0);
      codePoints.add(codePoint);
    }
  });

  it("gives a Phosphor pick the Material code older clients can draw", () => {
    expect(legacyMaterialCode("book-open")).toBe("&#XEA19");
    expect(legacyMaterialCode("acorn")).toBeUndefined();
  });
});

describe("Phosphor icon data", () => {
  it("loads both weights for a catalog icon and nothing for an unknown one", async () => {
    const regular = await loadPhosphorBody("book-open", "regular");
    const fill = await loadPhosphorBody("book-open", "fill");
    expect(regular).toContain("<path");
    expect(fill).toContain("<path");
    expect(fill).not.toBe(regular);
    expect(await loadPhosphorBody("not-an-icon", "regular")).toBeUndefined();
    expect(await loadPhosphorBody("constructor", "regular")).toBeUndefined();
  });
});
