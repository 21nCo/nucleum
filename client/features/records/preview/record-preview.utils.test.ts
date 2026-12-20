import { describe, expect, it } from "vitest";
import {
  pluralize,
  resolvePreviewImage
} from "@nucleum/features/records/preview/record-preview.utils";

describe("resolvePreviewImage", () => {
  it("prefers a cover and skips plain colour and gradient covers", () => {
    expect(resolvePreviewImage({ cover: "unsplash_https://example.test/a.jpg" })).toEqual({
      kind: "cover",
      cover: "unsplash_https://example.test/a.jpg"
    });
    expect(resolvePreviewImage({ cover: "hex_#ffffff" })).toBeUndefined();
    expect(resolvePreviewImage({ cover: "gradient_3" })).toBeUndefined();
  });

  it("uses a web page's link image", () => {
    expect(
      resolvePreviewImage({
        contentType: "WEB_PAGE",
        metadata: { ogImage: "https://example.test/og.png" }
      })
    ).toEqual({ kind: "url", src: "https://example.test/og.png" });
  });

  it("uses an image note's file", () => {
    expect(resolvePreviewImage({ contentType: "IMAGE", file: "file:test-image" })).toEqual({
      kind: "fileId",
      id: "file:test-image"
    });
  });

  it("has no image for records without one", () => {
    expect(resolvePreviewImage(undefined)).toBeUndefined();
    expect(resolvePreviewImage({ label: "Plain" })).toBeUndefined();
    expect(resolvePreviewImage({ contentType: "SIMPLE_TEXT", text: "x" })).toBeUndefined();
  });
});

describe("pluralize", () => {
  it("uses the singular only for one", () => {
    expect(pluralize(1, "item")).toBe("1 item");
    expect(pluralize(0, "item")).toBe("0 items");
    expect(pluralize(3, "section")).toBe("3 sections");
  });
});
