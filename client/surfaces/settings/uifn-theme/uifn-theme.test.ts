import { render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Theme, type ColorScheme } from "@21n/theme/appearance.type";
import { AppStyle } from "@21n/theme/app-style";
import colorSchemes from "@21n/theme/colorschemes.json";
import appearance from "@nucleum/shared-state/appearance/appearance.store";
import {
  DEFAULT_UIFN_DARK_COLORS,
  DEFAULT_UIFN_FONT_FAMILY,
  DEFAULT_UIFN_LIGHT_COLORS,
  DEFAULT_UIFN_THEME_MODE,
  DEFAULT_UIFN_TOKENS,
  UIFN_TOKEN_NAMES,
  formatUifnTokensStyle,
  mapNucleumAppearanceToUifnTokens,
  resolveUifnThemeMode
} from "./uifn-theme";
import UifnThemeBoundary from "./UifnThemeBoundary.svelte";

const allColorSchemes = colorSchemes as ColorScheme[];
const lightBlueScheme = allColorSchemes.find(
  (scheme) => scheme.id === "colorscheme:clean_tidyblue_light"
)!;
const darkBlueScheme = allColorSchemes.find(
  (scheme) => scheme.id === "colorscheme:clean_tidyblue_dark"
)!;
const darkOxideScheme = allColorSchemes.find(
  (scheme) => scheme.id === "colorscheme:clean_tidyoxide_dark"
)!;
const darkSolarizedScheme = allColorSchemes.find(
  (scheme) => scheme.id === "colorscheme:clean_solarized_dark"
)!;

describe("mapNucleumAppearanceToUifnTokens", () => {
  it("maps light and dark appearance to a complete, distinct --uifn-* token set", () => {
    const lightTokens = mapNucleumAppearanceToUifnTokens({
      theme: Theme.LIGHT,
      colorScheme: lightBlueScheme,
      appStyle: AppStyle.Boxed
    });
    const darkTokens = mapNucleumAppearanceToUifnTokens({
      theme: Theme.DARK,
      colorScheme: darkBlueScheme,
      appStyle: AppStyle.Boxed
    });

    expect(UIFN_TOKEN_NAMES.length).toBeGreaterThanOrEqual(80);
    for (const tokenName of UIFN_TOKEN_NAMES) {
      expect(tokenName.startsWith("--uifn-")).toBe(true);
      expect(lightTokens[tokenName]).toBeTruthy();
      expect(darkTokens[tokenName]).toBeTruthy();
    }

    expect(lightTokens["--uifn-color-surface-canvas"]).toBe(
      lightBlueScheme.colors.bgs1
    );
    expect(darkTokens["--uifn-color-surface-canvas"]).toBe(
      darkBlueScheme.colors.bgs1
    );
    expect(lightTokens["--uifn-color-surface-canvas"]).not.toBe(
      darkTokens["--uifn-color-surface-canvas"]
    );
    expect(lightTokens["--uifn-color-text-primary"]).toBe(
      lightBlueScheme.colors.fgs1
    );
    expect(darkTokens["--uifn-color-text-primary"]).toBe(
      darkBlueScheme.colors.fgs1
    );
    expect(lightTokens["--uifn-color-accent-contrast"]).toBe(
      lightBlueScheme.colors.bgs1
    );
    expect(darkTokens["--uifn-color-accent-contrast"]).toBe(
      darkBlueScheme.colors.fgs1
    );
    expect(lightTokens["--uifn-elevation-shadow-md"]).not.toBe(
      darkTokens["--uifn-elevation-shadow-md"]
    );
  });

  it("produces a complete non-empty token set for every defined Nucleum color scheme", () => {
    for (const scheme of allColorSchemes) {
      const tokens = mapNucleumAppearanceToUifnTokens({
        theme: scheme.isDark ? Theme.DARK : Theme.LIGHT,
        colorScheme: scheme
      });
      for (const tokenName of UIFN_TOKEN_NAMES) {
        expect(tokens[tokenName]).toBeTruthy();
      }
    }
  });

  it("respects isActiveFgFg and isNeverFgFg for accent contrast", () => {
    const oxideTokens = mapNucleumAppearanceToUifnTokens({
      theme: Theme.DARK,
      colorScheme: darkOxideScheme
    });
    const solarizedTokens = mapNucleumAppearanceToUifnTokens({
      theme: Theme.DARK,
      colorScheme: darkSolarizedScheme
    });

    expect(oxideTokens["--uifn-color-accent-contrast"]).toBe(
      darkOxideScheme.colors.bgs1
    );
    expect(solarizedTokens["--uifn-color-accent-contrast"]).toBe(
      darkSolarizedScheme.colors.bgs1
    );
  });

  it("maps app style and typeface preferences per mode", () => {
    const roundedDark = mapNucleumAppearanceToUifnTokens({
      theme: Theme.DARK,
      colorScheme: darkBlueScheme,
      appStyle: AppStyle.Boxed,
      darkAppStyle: AppStyle.Rounded,
      typeface: "Sen",
      darkTypeface: "Space Grotesk",
      fallbackTypeface: "system-ui, sans-serif"
    });
    const boxedLight = mapNucleumAppearanceToUifnTokens({
      theme: Theme.LIGHT,
      colorScheme: lightBlueScheme,
      appStyle: AppStyle.Boxed,
      darkAppStyle: AppStyle.Rounded,
      typeface: "Sen",
      darkTypeface: "Space Grotesk",
      fallbackTypeface: "system-ui, sans-serif"
    });

    expect(roundedDark["--uifn-radius-md"]).toBe("10px");
    expect(boxedLight["--uifn-radius-md"]).toBe("6px");
    expect(roundedDark["--uifn-typography-family-sans"]).toBe(
      "Space Grotesk, system-ui, sans-serif"
    );
    expect(boxedLight["--uifn-typography-family-sans"]).toBe(
      "Sen, system-ui, sans-serif"
    );
  });

  it.each([
    ["undefined input", undefined],
    ["null input", null],
    ["empty object", {}],
    ["invalid theme string", { theme: "sepia" }]
  ])(
    "falls back to named constants when appearance is missing (%s)",
    (_label, input) => {
      expect(resolveUifnThemeMode(input)).toBe(DEFAULT_UIFN_THEME_MODE);
      const tokens = mapNucleumAppearanceToUifnTokens(input);
      expect(tokens).toEqual(DEFAULT_UIFN_TOKENS);
      expect(tokens["--uifn-color-surface-canvas"]).toBe(
        DEFAULT_UIFN_LIGHT_COLORS.bgs1
      );
      expect(tokens["--uifn-color-text-primary"]).toBe(
        DEFAULT_UIFN_LIGHT_COLORS.fgs1
      );
      expect(tokens["--uifn-typography-family-sans"]).toBe(
        DEFAULT_UIFN_FONT_FAMILY
      );
    }
  );

  it("falls back to named dark constants when theme is dark but colorScheme is missing or partial", () => {
    const missingScheme = mapNucleumAppearanceToUifnTokens({
      theme: Theme.DARK,
      colorScheme: null
    });
    expect(missingScheme["--uifn-color-surface-canvas"]).toBe(
      DEFAULT_UIFN_DARK_COLORS.bgs1
    );
    expect(missingScheme["--uifn-color-text-primary"]).toBe(
      DEFAULT_UIFN_DARK_COLORS.fgs1
    );

    const partialScheme = mapNucleumAppearanceToUifnTokens({
      theme: Theme.DARK,
      colorScheme: {
        isDark: true,
        colors: {
          bgs1: "hsl(240 10% 8%)",
          fgs1: "   ",
          aps1: "red; color: blue"
        }
      }
    });
    expect(partialScheme["--uifn-color-surface-canvas"]).toBe(
      "hsl(240 10% 8%)"
    );
    expect(partialScheme["--uifn-color-text-primary"]).toBe(
      DEFAULT_UIFN_DARK_COLORS.fgs1
    );
    expect(partialScheme["--uifn-color-accent-solid"]).toBe(
      DEFAULT_UIFN_DARK_COLORS.aps1
    );
  });

  it("sanitizes unsafe values during inline style serialization", () => {
    const tampered = {
      ...DEFAULT_UIFN_TOKENS,
      "--uifn-color-surface-canvas": "red; --colors-bgs1: black"
    };
    const serialized = formatUifnTokensStyle(tampered);

    expect(serialized).toContain(
      `--uifn-color-surface-canvas:${DEFAULT_UIFN_TOKENS["--uifn-color-surface-canvas"]};`
    );
    expect(serialized).not.toContain("--colors-bgs1");
  });
});

describe("UifnThemeBoundary", () => {
  beforeEach(() => {
    document.documentElement.style.setProperty("--colors-bgs1", "255 255 255");
    document.documentElement.style.setProperty("--colors-fgs1", "51 51 51");
    document.documentElement.style.setProperty("--app-control-radius", "6px");
    appearance.update((current) => ({
      ...current,
      isSyncWithSystem: false,
      userThemeSetting: Theme.LIGHT,
      systemTheme: Theme.LIGHT,
      theme: Theme.LIGHT,
      lightColorSchemeId: lightBlueScheme.id,
      darkColorSchemeId: darkBlueScheme.id,
      colorScheme: lightBlueScheme,
      appStyle: AppStyle.Boxed,
      darkAppStyle: null
    }));
  });

  afterEach(() => {
    document.documentElement.style.removeProperty("--colors-bgs1");
    document.documentElement.style.removeProperty("--colors-fgs1");
    document.documentElement.style.removeProperty("--app-control-radius");
  });

  it("scopes --uifn-* tokens to the wrapper without mutating app chrome variables", async () => {
    render(UifnThemeBoundary);
    const boundary = screen.getByTestId("uifn-theme-boundary");

    expect(boundary.getAttribute("data-uifn-theme-boundary")).toBe("true");
    expect(boundary.getAttribute("data-uifn-theme")).toBe(Theme.LIGHT);
    for (const tokenName of UIFN_TOKEN_NAMES) {
      expect(boundary.style.getPropertyValue(tokenName)).toBeTruthy();
      expect(document.documentElement.style.getPropertyValue(tokenName)).toBe(
        ""
      );
      expect(document.body.style.getPropertyValue(tokenName)).toBe("");
    }
    expect(boundary.style.getPropertyValue("--uifn-color-surface-canvas")).toBe(
      lightBlueScheme.colors.bgs1
    );
    expect(boundary.style.getPropertyValue("--uifn-color-text-primary")).toBe(
      lightBlueScheme.colors.fgs1
    );

    expect(
      document.documentElement.style.getPropertyValue("--uifn-color-surface-canvas")
    ).toBe("");
    expect(
      document.body.style.getPropertyValue("--uifn-color-surface-canvas")
    ).toBe("");
    expect(
      document.documentElement.style.getPropertyValue("--colors-bgs1")
    ).toBe("255 255 255");
    expect(
      document.documentElement.style.getPropertyValue("--colors-fgs1")
    ).toBe("51 51 51");
    expect(
      document.documentElement.style.getPropertyValue("--app-control-radius")
    ).toBe("6px");
    expect(boundary.style.getPropertyValue("--colors-bgs1")).toBe("");
    expect(boundary.style.getPropertyValue("--app-control-radius")).toBe("");

    appearance.switchTheme(Theme.DARK);
    await waitFor(() =>
      expect(boundary.getAttribute("data-uifn-theme")).toBe(Theme.DARK)
    );
    expect(boundary.style.getPropertyValue("--uifn-color-surface-canvas")).toBe(
      darkBlueScheme.colors.bgs1
    );
    expect(boundary.style.getPropertyValue("--uifn-color-text-primary")).toBe(
      darkBlueScheme.colors.fgs1
    );
    expect(
      document.documentElement.style.getPropertyValue("--colors-bgs1")
    ).toBe("255 255 255");
    expect(
      document.documentElement.style.getPropertyValue("--uifn-color-surface-canvas")
    ).toBe("");
  });

  it("falls back to named defaults when passed a null appearance override", () => {
    render(UifnThemeBoundary, {
      props: {
        appearance: null,
        testId: "fallback-boundary"
      }
    });
    const boundary = screen.getByTestId("fallback-boundary");

    expect(boundary.getAttribute("data-uifn-theme")).toBe(
      DEFAULT_UIFN_THEME_MODE
    );
    expect(boundary.style.getPropertyValue("--uifn-color-surface-canvas")).toBe(
      DEFAULT_UIFN_LIGHT_COLORS.bgs1
    );
    expect(
      boundary.style.getPropertyValue("--uifn-typography-family-sans")
    ).toBe(DEFAULT_UIFN_FONT_FAMILY);
  });
});
