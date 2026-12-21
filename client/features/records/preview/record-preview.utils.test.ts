import { describe, expect, it } from "vitest";
import {
  pluralize,
  resolvePreviewAvatar,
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

describe("resolvePreviewAvatar", () => {
  it("takes the first drawable avatar of a list", () => {
    const emoji = { type: "EMOJI", code: "1f4d6" };
    expect(resolvePreviewAvatar([{}, emoji])).toBe(emoji);
  });

  it("returns nothing when no avatar draws, so the icon shows", () => {
    expect(resolvePreviewAvatar([{}, { type: "ICON", code: "" }])).toBeUndefined();
    expect(resolvePreviewAvatar(undefined)).toBeUndefined();
  });

  it("keeps a single drawable avatar", () => {
    const upload = { type: "CUSTOM_UPLOAD", file: "file:test-avatar" };
    expect(resolvePreviewAvatar(upload)).toBe(upload);
  });

  it("does not treat a trashed record's cover as its image", () => {
    expect(
      resolvePreviewImage({ cover: "file:test-cover", trashedAt: "2026-01-01" })
    ).toBeUndefined();
  });
});
