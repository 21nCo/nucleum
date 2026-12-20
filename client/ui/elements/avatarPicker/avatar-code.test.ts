import { describe, expect, it } from "vitest";
import { isDrawableAvatar } from "@21n/ui/elements/avatarPicker/avatar-code";

describe("isDrawableAvatar", () => {
  it("accepts emoji and icon avatars whose code renders", () => {
    expect(isDrawableAvatar({ type: "EMOJI", code: "&#X1F4DA" })).toBe(true);
    expect(isDrawableAvatar({ type: "ICON", code: "&#XEA19", isFilled: false })).toBe(true);
    expect(isDrawableAvatar({ type: "ICON", code: "menu_book", isFilled: false })).toBe(true);
  });

  it("accepts uploaded avatars, but not icons stored by name only", () => {
    expect(isDrawableAvatar({ type: "CUSTOM_UPLOAD", file: "file:test-avatar" })).toBe(true);
    expect(isDrawableAvatar({ type: "ICON", name: "book-open", isFilled: false })).toBe(false);
  });

  it("rejects avatars that draw nothing", () => {
    expect(isDrawableAvatar(undefined)).toBe(false);
    expect(isDrawableAvatar({})).toBe(false);
    expect(isDrawableAvatar({ type: "EMOJI", code: "" })).toBe(false);
    expect(isDrawableAvatar({ type: "ICON", code: "<b>x</b>" })).toBe(false);
  });
});
