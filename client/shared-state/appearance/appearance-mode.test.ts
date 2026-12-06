import { describe, expect, it } from "vitest";
import { Theme } from "@21n/theme/appearance.type";
import { AppStyle } from "@21n/theme/app-style";
import {
  resolveDarkAppStyle,
  resolveDarkTypeface,
  resolveModeAppStyle,
  resolveModeTypeface
} from "@nucleum/shared-state/appearance/appearance-mode";

describe("appearance per mode", () => {
  const settings = {
    appStyle: AppStyle.Boxed,
    darkAppStyle: AppStyle.Rounded,
    typeface: "Sen",
    darkTypeface: "Inter"
  };

  it("uses dark mode's own style and font only in dark mode", () => {
    expect(resolveModeAppStyle(settings, Theme.DARK)).toBe(AppStyle.Rounded);
    expect(resolveModeAppStyle(settings, Theme.LIGHT)).toBe(AppStyle.Boxed);
    expect(resolveModeTypeface(settings, Theme.DARK)).toBe("Inter");
    expect(resolveModeTypeface(settings, Theme.LIGHT)).toBe("Sen");
  });

  it("follows light mode when dark mode has none", () => {
    const shared = { appStyle: AppStyle.Semi, typeface: "Sen" };
    expect(resolveModeAppStyle(shared, Theme.DARK)).toBe(AppStyle.Semi);
    expect(resolveModeTypeface({ ...shared, darkTypeface: null }, Theme.DARK)).toBe(
      "Sen"
    );
  });

  it("drops unknown stored values", () => {
    expect(resolveDarkAppStyle("square")).toBeNull();
    expect(resolveDarkAppStyle(undefined)).toBeNull();
    expect(resolveDarkTypeface("  ")).toBeNull();
    expect(resolveDarkTypeface("Inter")).toBe("Inter");
  });
});
