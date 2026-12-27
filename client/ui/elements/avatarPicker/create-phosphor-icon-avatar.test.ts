import { describe, expect, it } from "vitest";

import { AvatarType } from "./avatar.type";
import { createPhosphorIconAvatar, resolveIconAvatar } from "./icon-avatar";
import { PHOSPHOR_ICON_SET } from "./phosphor-data";

describe("createPhosphorIconAvatar", () => {
  it.each([
    { name: "info", code: "&#XE88E" },
    { name: "acorn", code: null }
  ])("stores $name with the legacy code $code", ({ name, code }) => {
    const stored = { type: AvatarType.ICON, set: PHOSPHOR_ICON_SET, name, code };
    expect(createPhosphorIconAvatar(name)).toStrictEqual(stored);
    expect(createPhosphorIconAvatar(name, { isFilled: true })).toStrictEqual({
      ...stored,
      isFilled: true
    });
    expect(createPhosphorIconAvatar(name, { isFilled: false })).toStrictEqual({
      ...stored,
      isFilled: false
    });
  });

  it("is drawn as the Phosphor icon it names", () => {
    expect(resolveIconAvatar(createPhosphorIconAvatar("info"))).toEqual({
      kind: "phosphor",
      name: "info"
    });
  });
});
