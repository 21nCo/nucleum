import { describe, expect, it } from "vitest";
import { AppStyle } from "@21n/theme/app-style";
import { resolveAppearanceProfileSummary } from "./appearance-profile-summary";

describe("resolveAppearanceProfileSummary", () => {
  it("names one scheme when light and dark share it", () => {
    expect(
      resolveAppearanceProfileSummary({
        lightLabel: "ember",
        darkLabel: "Ember",
        appStyle: AppStyle.Rounded,
        typeface: "Urbanist"
      })
    ).toBe("Ember \u00B7 Rounded \u00B7 Urbanist");
  });

  it("names both schemes when they differ", () => {
    expect(
      resolveAppearanceProfileSummary({
        lightLabel: "blue",
        darkLabel: "Oxide",
        appStyle: AppStyle.Semi,
        typeface: "Sen"
      })
    ).toBe("Blue / Oxide \u00B7 Semi-rounded \u00B7 Sen");
  });

  it("names both styles and fonts when dark mode has its own", () => {
    expect(
      resolveAppearanceProfileSummary({
        lightLabel: "Lilac",
        darkLabel: "Lilac",
        appStyle: AppStyle.Boxed,
        darkAppStyle: AppStyle.Rounded,
        typeface: "Sen",
        darkTypeface: "Inter"
      })
    ).toBe("Lilac \u00B7 Boxed / Rounded \u00B7 Sen / Inter");
  });

  it("leaves out missing parts", () => {
    expect(resolveAppearanceProfileSummary({ appStyle: AppStyle.Boxed })).toBe(
      "Boxed"
    );
  });
});
