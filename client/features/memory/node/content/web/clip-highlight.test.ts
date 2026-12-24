import { describe, expect, it } from "vitest";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import {
  resolveClipHighlightColor,
  resolveKindlePlace
} from "@nucleum/features/memory/node/content/web/clip-highlight";

describe("resolveKindlePlace", () => {
  it("joins the page and the location", () => {
    expect(resolveKindlePlace({ body: { page: 42, location: 610 } })).toBe(
      "Page 42 · Location 610"
    );
  });

  it("keeps whichever of the two the passage has", () => {
    expect(resolveKindlePlace({ body: { location: 220 } })).toBe("Location 220");
    expect(resolveKindlePlace({ body: { page: 3 } })).toBe("Page 3");
  });

  it("is empty without either", () => {
    expect(resolveKindlePlace({ body: {} })).toBe("");
    expect(resolveKindlePlace(undefined)).toBe("");
  });
});

describe("resolveClipHighlightColor", () => {
  it("scales a Kindle colour's opacity", () => {
    expect(
      resolveClipHighlightColor(
        { contentType: NodeType.KINDLE_HIGHLIGHT, body: { color: "yellow" } },
        undefined,
        1
      )
    ).toBe("rgba(255, 255, 0, 0.75)");
  });

  it("has no colour without a highlighter or Kindle colour", () => {
    expect(
      resolveClipHighlightColor({ contentType: NodeType.WEB_TEXT_BOOKMARK, body: {} }, [])
    ).toBeUndefined();
  });
});
