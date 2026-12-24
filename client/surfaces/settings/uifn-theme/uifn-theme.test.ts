import { render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getTheme, mountTheme, themeToVars } from "@uifn/theme";
import { createThemeFromPalette } from "@uifn/theme/palette";
import { Theme, type ColorScheme } from "@21n/theme/appearance.type";
import { AppStyle, resolveAppStyleTokens } from "@21n/theme/app-style";
import colorSchemes from "@21n/theme/colorschemes.json";
import { contrastRatio } from "@21n/theme/frame-palette.js";
import appearance from "@nucleum/shared-state/appearance/appearance.store";
import {
  DEFAULT_UIFN_DARK_COLORS,
  DEFAULT_UIFN_DARK_COLOR_SCHEME_ID,
  DEFAULT_UIFN_FONT_FAMILY,
  DEFAULT_UIFN_LIGHT_COLORS,
  DEFAULT_UIFN_LIGHT_COLOR_SCHEME_ID,
  DEFAULT_UIFN_THEME_MODE,
  DEFAULT_UIFN_THEME_NAME,
  DEFAULT_UIFN_TOKENS,
  createNucleumUifnTheme,
  mapNucleumAppearanceToUifnPalette,
  mapNucleumAppearanceToUifnTokens,
  normalizeNucleumColorToUifnColor,
  resolveUifnThemeMode
} from "./uifn-theme";
import UifnThemeBoundary from "./UifnThemeBoundary.svelte";

const allColorSchemes = colorSchemes as ColorScheme[];
const lightBlueScheme = allColorSchemes.find(
  (scheme) => scheme.id === DEFAULT_UIFN_LIGHT_COLOR_SCHEME_ID
)!;
const darkBlueScheme = allColorSchemes.find(
  (scheme) => scheme.id === DEFAULT_UIFN_DARK_COLOR_SCHEME_ID
)!;
const darkOxideScheme = allColorSchemes.find(
  (scheme) => scheme.id === "colorscheme:clean_tidyoxide_dark"
)!;
const darkSolarizedScheme = allColorSchemes.find(
  (scheme) => scheme.id === "colorscheme:clean_solarized_dark"
)!;

const firstPartyLightKeys = Object.keys(
  themeToVars(getTheme("uifn-light"))
).sort();
const firstPartyDarkKeys = Object.keys(
  themeToVars(getTheme("uifn-dark"))
).sort();
const packagePaletteKeys = Object.keys(
  themeToVars(
    createThemeFromPalette({
      name: DEFAULT_UIFN_THEME_NAME,
      light: mapNucleumAppearanceToUifnPalette(null, Theme.LIGHT),
      dark: mapNucleumAppearanceToUifnPalette(null, Theme.DARK)
    }).light
  )
).sort();

const packageRadiusFull = themeToVars(
  createThemeFromPalette({
    name: "package-defaults",
    light: { canvas: "#ffffff", text: "#000000", accent: "#0000ff" },
    dark: { canvas: "#000000", text: "#ffffff", accent: "#0000ff" }
  }).light
)["--uifn-radius-full"];

const MIN_TEXT_CONTRAST = 4.5;

function hexToHsl(hex: string): string {
  const digits = hex.slice(1);
  const pairs = digits.length === 3 ? digits.replace(/./g, "$&$&") : digits;
  expect(pairs).toMatch(/^[0-9a-f]{6}$/i);
  const [r, g, b] = [0, 2, 4].map(
    (start) => Number.parseInt(pairs.slice(start, start + 2), 16) / 255
  );
  const max = Math.max(r, g, b);
  const range = max - Math.min(r, g, b);
  const lightness = max - range / 2;
  if (range === 0) return `hsl(0 0% ${(lightness * 100).toFixed(6)}%)`;
  const sector =
    max === r ? (g - b) / range + 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
  const saturation = range / (1 - Math.abs(2 * lightness - 1));
  return `hsl(${((sector % 6) * 60).toFixed(6)} ${(saturation * 100).toFixed(6)}% ${(lightness * 100).toFixed(6)}%)`;
}

function measureContrast(foreground: string, background: string): number {
  return contrastRatio(hexToHsl(foreground), hexToHsl(background));
}

describe("mapNucleumAppearanceToUifnTokens", () => {
  it("emits the complete @uifn/theme@0.0.14 token set for light and dark appearance", () => {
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

    const lightKeys = Object.keys(lightTokens).sort();
    const darkKeys = Object.keys(darkTokens).sort();

    expect(lightKeys).toEqual(packagePaletteKeys);
    expect(darkKeys).toEqual(packagePaletteKeys);

    for (const tokenName of firstPartyLightKeys) {
      expect(lightTokens[tokenName as `--uifn-${string}`]).toBeTruthy();
    }
    for (const tokenName of firstPartyDarkKeys) {
      expect(darkTokens[tokenName as `--uifn-${string}`]).toBeTruthy();
    }

    expect(lightTokens["--uifn-color-info-solid"]).toBeTruthy();
    expect(lightTokens["--uifn-color-accent-border"]).toBeTruthy();
    expect(lightTokens["--uifn-color-overlay-scrim"]).toBeTruthy();
    expect(lightTokens["--uifn-color-focus-ring"]).toBeTruthy();
    expect(lightTokens["--uifn-color-text-subtle"]).toBeTruthy();
    expect(lightTokens["--uifn-color-custom-emphasis"]).toBeTruthy();

    expect(lightTokens["--uifn-color-surface-canvas"]).toBe(
      normalizeNucleumColorToUifnColor(lightBlueScheme.colors.bgs1, "#ffffff")
    );
    expect(darkTokens["--uifn-color-surface-canvas"]).toBe(
      normalizeNucleumColorToUifnColor(darkBlueScheme.colors.bgs1, "#000000")
    );
    expect(lightTokens["--uifn-color-surface-canvas"]).not.toBe(
      darkTokens["--uifn-color-surface-canvas"]
    );
    expect(lightTokens["--uifn-color-text-primary"]).toBe(
      normalizeNucleumColorToUifnColor(lightBlueScheme.colors.fgs1, "#000000")
    );
    expect(darkTokens["--uifn-color-text-primary"]).toBe(
      normalizeNucleumColorToUifnColor(darkBlueScheme.colors.fgs1, "#ffffff")
    );
  });

  it("produces the complete validated token set with >=4.5:1 semantic label contrast for every Nucleum color scheme", () => {
    const semanticPairs = [
      ["--uifn-color-accent-contrast", "--uifn-color-accent-solid"],
      ["--uifn-color-danger-contrast", "--uifn-color-danger-solid"],
      ["--uifn-color-warning-contrast", "--uifn-color-warning-solid"],
      ["--uifn-color-success-contrast", "--uifn-color-success-solid"],
      ["--uifn-color-info-contrast", "--uifn-color-info-solid"]
    ] as const;

    const ownColorTokens = [
      ["--uifn-color-surface-canvas", "bgs1"],
      ["--uifn-color-text-primary", "fgs1"],
      ["--uifn-color-accent-solid", "aps1"]
    ] as const;

    for (const scheme of allColorSchemes) {
      const tokens = mapNucleumAppearanceToUifnTokens({
        theme: scheme.isDark ? Theme.DARK : Theme.LIGHT,
        colorScheme: scheme
      });
      expect(Object.keys(tokens).sort()).toEqual(packagePaletteKeys);
      for (const tokenName of packagePaletteKeys) {
        expect(tokens[tokenName as `--uifn-${string}`]).toBeTruthy();
      }
      for (const [labelToken, fillToken] of semanticPairs) {
        expect(
          measureContrast(tokens[labelToken], tokens[fillToken])
        ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
      const schemeColors: Record<string, string | undefined> = scheme.colors;
      for (const [tokenName, slot] of ownColorTokens) {
        expect(schemeColors[slot], `${scheme.id} ${slot}`).toBeTruthy();
        expect(tokens[tokenName], `${scheme.id} ${tokenName}`).toBe(
          normalizeNucleumColorToUifnColor(schemeColors[slot], "#010203")
        );
      }
    }
  });

  it("reads the fallback palettes from the default Nucleum color schemes", () => {
    const lightColors: Record<string, string | undefined> =
      lightBlueScheme.colors;
    const darkColors: Record<string, string | undefined> =
      darkBlueScheme.colors;

    for (const [key, value] of Object.entries(DEFAULT_UIFN_LIGHT_COLORS)) {
      expect(value).toBe(lightColors[key]);
    }
    for (const [key, value] of Object.entries(DEFAULT_UIFN_DARK_COLORS)) {
      expect(value).toBe(darkColors[key]);
    }
  });

  it.each([
    ["colorscheme:clean_tidyred_dark", Theme.DARK],
    ["colorscheme:clean_tidyiris_light", Theme.LIGHT]
  ] as const)(
    "produces distinct depth-3 and depth-4 surfaces when %s omits bgs5",
    (schemeId, theme) => {
      const scheme = allColorSchemes.find(
        (candidate) => candidate.id === schemeId
      )!;
      const tokens = mapNucleumAppearanceToUifnTokens({
        theme,
        colorScheme: scheme
      });

      expect(tokens["--uifn-color-surface-depth-3"]).toBeTruthy();
      expect(tokens["--uifn-color-surface-depth-4"]).toBeTruthy();
      expect(tokens["--uifn-color-surface-depth-4"]).not.toBe(
        tokens["--uifn-color-surface-depth-3"]
      );
    }
  );

  it("respects isActiveFgFg and isNeverFgFg when choosing accent contrast tokens", () => {
    const oxideTokens = mapNucleumAppearanceToUifnTokens({
      theme: Theme.DARK,
      colorScheme: darkOxideScheme
    });
    const solarizedTokens = mapNucleumAppearanceToUifnTokens({
      theme: Theme.DARK,
      colorScheme: darkSolarizedScheme
    });

    expect(
      measureContrast(
        oxideTokens["--uifn-color-accent-contrast"],
        oxideTokens["--uifn-color-accent-solid"]
      )
    ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(
      measureContrast(
        solarizedTokens["--uifn-color-accent-contrast"],
        solarizedTokens["--uifn-color-accent-solid"]
      )
    ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(
      measureContrast(
        oxideTokens["--uifn-color-accent-text"],
        oxideTokens["--uifn-color-accent-subtle"]
      )
    ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(
      measureContrast(
        solarizedTokens["--uifn-color-accent-text"],
        solarizedTokens["--uifn-color-accent-subtle"]
      )
    ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });

  it("derives radius tokens from resolveAppStyleTokens and typeface preferences per mode", () => {
    const roundedDark = mapNucleumAppearanceToUifnTokens({
      theme: Theme.DARK,
      colorScheme: darkBlueScheme,
      appStyle: AppStyle.Boxed,
      darkAppStyle: AppStyle.Rounded,
      typeface: "Sen",
      darkTypeface: "Space Grotesk",
      fallbackTypeface: "system-ui, sans-serif"
    });
    const semiLight = mapNucleumAppearanceToUifnTokens({
      theme: Theme.LIGHT,
      colorScheme: lightBlueScheme,
      appStyle: AppStyle.Semi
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

    const rounded = resolveAppStyleTokens(AppStyle.Rounded);
    const semi = resolveAppStyleTokens(AppStyle.Semi);
    const boxed = resolveAppStyleTokens(AppStyle.Boxed);

    expect(roundedDark["--uifn-radius-sm"]).toBe(rounded["--app-control-radius"]);
    expect(roundedDark["--uifn-radius-md"]).toBe(rounded["--app-control-radius"]);
    expect(roundedDark["--uifn-radius-lg"]).toBe(rounded["--app-panel-radius"]);
    expect(roundedDark["--uifn-radius-xl"]).toBe(rounded["--app-panel-radius"]);
    expect(roundedDark["--uifn-radius-full"]).toBe(packageRadiusFull);

    expect(semiLight["--uifn-radius-md"]).toBe(semi["--app-control-radius"]);
    expect(semiLight["--uifn-radius-lg"]).toBe(semi["--app-panel-radius"]);

    expect(boxedLight["--uifn-radius-md"]).toBe(boxed["--app-control-radius"]);
    expect(boxedLight["--uifn-radius-lg"]).toBe(boxed["--app-panel-radius"]);
    expect(boxedLight["--uifn-radius-full"]).toBe(packageRadiusFull);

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
        normalizeNucleumColorToUifnColor(
          DEFAULT_UIFN_LIGHT_COLORS.bgs1,
          "#ffffff"
        )
      );
      expect(tokens["--uifn-color-text-primary"]).toBe(
        normalizeNucleumColorToUifnColor(
          DEFAULT_UIFN_LIGHT_COLORS.fgs1,
          "#000000"
        )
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
      normalizeNucleumColorToUifnColor(DEFAULT_UIFN_DARK_COLORS.bgs1, "#000000")
    );
    expect(missingScheme["--uifn-color-text-primary"]).toBe(
      normalizeNucleumColorToUifnColor(DEFAULT_UIFN_DARK_COLORS.fgs1, "#ffffff")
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
      normalizeNucleumColorToUifnColor("hsl(240 10% 8%)", "#000000")
    );
    expect(partialScheme["--uifn-color-text-primary"]).toBe(
      normalizeNucleumColorToUifnColor(DEFAULT_UIFN_DARK_COLORS.fgs1, "#ffffff")
    );
    expect(partialScheme["--uifn-color-accent-solid"]).toBe(
      normalizeNucleumColorToUifnColor(DEFAULT_UIFN_DARK_COLORS.aps1, "#000000")
    );
  });

  it.each([
    [Theme.LIGHT, "hsl(0 0% 100%)", "hsl(0 0% 85%)"],
    [Theme.DARK, "hsl(0 0% 5%)", "hsl(0 0% 20%)"]
  ])(
    "replaces only the unreadable text colors of a %s scheme",
    (theme, canvas, unreadable) => {
      const tokens = mapNucleumAppearanceToUifnTokens({
        theme,
        colorScheme: {
          isDark: theme === Theme.DARK,
          colors: {
            bgs1: canvas,
            fgs1: unreadable,
            fgs2: unreadable,
            fgs3: unreadable,
            aps1: "hsl(280 60% 45%)"
          }
        }
      });

      expect(tokens["--uifn-color-surface-canvas"]).toBe(
        normalizeNucleumColorToUifnColor(canvas, "#010203")
      );
      expect(tokens["--uifn-color-accent-solid"]).toBe(
        normalizeNucleumColorToUifnColor("hsl(280 60% 45%)", "#010203")
      );
      expect(
        measureContrast(
          tokens["--uifn-color-text-primary"],
          tokens["--uifn-color-surface-canvas"]
        )
      ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      for (const role of ["primary", "secondary", "muted"] as const) {
        expect(tokens[`--uifn-color-text-${role}`]).not.toBe(
          normalizeNucleumColorToUifnColor(unreadable, "#010203")
        );
      }
    }
  );

  it.each([
    ["positive", "9".repeat(400)],
    ["negative", `-${"9".repeat(400)}`]
  ])("falls back for only the field whose %s hue overflows a number", (_label, hue) => {
    const overflowing = `hsl(${hue} 50% 50%)`;
    expect(normalizeNucleumColorToUifnColor(overflowing, "#010203")).toBe("#010203");

    const tokens = mapNucleumAppearanceToUifnTokens({
      theme: Theme.LIGHT,
      colorScheme: {
        isDark: false,
        colors: {
          bgs1: "hsl(60 30% 98%)",
          fgs1: "hsl(280 40% 12%)",
          aps1: overflowing
        }
      }
    });
    expect(tokens["--uifn-color-accent-solid"]).toBe(
      normalizeNucleumColorToUifnColor(DEFAULT_UIFN_LIGHT_COLORS.aps1, "#010203")
    );
    expect(tokens["--uifn-color-surface-canvas"]).toBe(
      normalizeNucleumColorToUifnColor("hsl(60 30% 98%)", "#010203")
    );
    expect(tokens["--uifn-color-text-primary"]).toBe(
      normalizeNucleumColorToUifnColor("hsl(280 40% 12%)", "#010203")
    );
  });

  it.each([
    ["a repeated comma", "hsl(120,,50%,50%)"],
    ["a repeated comma after a space", "hsl(120 50%,, 50%)"],
    ["a comma then a space", "hsl(120, 50% 50%)"],
    ["a space then a comma", "hsl(120 50%, 50%)"],
    ["a missing separator", "hsl(120 50%50%)"],
    ["a slash alpha after commas", "hsl(120, 50%, 50% / 1)"],
    ["a comma alpha after spaces", "hsl(120 50% 50%, 1)"]
  ])("falls back for only the field whose HSL color has %s", (_label, malformed) => {
    expect(normalizeNucleumColorToUifnColor(malformed, "#010203")).toBe("#010203");

    const tokens = mapNucleumAppearanceToUifnTokens({
      theme: Theme.LIGHT,
      colorScheme: {
        isDark: false,
        colors: { bgs1: "hsl(60 30% 98%)", fgs1: "hsl(280 40% 12%)", aps1: malformed }
      }
    });
    expect(tokens["--uifn-color-accent-solid"]).toBe(
      normalizeNucleumColorToUifnColor(DEFAULT_UIFN_LIGHT_COLORS.aps1, "#010203")
    );
    expect(tokens["--uifn-color-surface-canvas"]).toBe(
      normalizeNucleumColorToUifnColor("hsl(60 30% 98%)", "#010203")
    );
  });

  it.each([
    "hsl(120,50%,50%)",
    "hsl( 120 , 50% , 50% )",
    "hsla(120, 50%, 50%, 1)",
    "hsl(120 50% 50%)",
    "hsl(120deg 50% 50% / 100%)"
  ])("converts the valid HSL form %s", (value) => {
    expect(normalizeNucleumColorToUifnColor(value, "#010203")).toBe("#40bf40");
  });

  it("uses the readable fgs2 shade for muted text when @uifn/theme rejects fgs3", () => {
    const [primary, secondary, unreadable] = (["fgs1", "fgs2", "fgs3"] as const).map(
      (slot) => normalizeNucleumColorToUifnColor(DEFAULT_UIFN_LIGHT_COLORS[slot], "#010203")
    );
    const input = { theme: Theme.LIGHT, colorScheme: lightBlueScheme };
    const palette = mapNucleumAppearanceToUifnPalette(input);
    const rejectedPalette = { ...palette, textMuted: unreadable };

    expect(() =>
      createThemeFromPalette({
        name: DEFAULT_UIFN_THEME_NAME,
        light: rejectedPalette,
        dark: rejectedPalette
      })
    ).toThrow("Palette colors do not meet the contrast budget.");

    const tokens = mapNucleumAppearanceToUifnTokens(input);
    expect(tokens["--uifn-color-text-primary"]).toBe(primary);
    expect(tokens["--uifn-color-text-muted"]).toBe(secondary);
    expect(tokens["--uifn-color-text-secondary"]).toBe(secondary);
    expect(secondary).not.toBe(primary);
  });

  it.each(allColorSchemes.map((scheme) => [scheme.id, scheme] as const))(
    "keeps a readable muted shade from %s instead of its primary text",
    (_id, scheme) => {
      const input = {
        theme: scheme.isDark ? Theme.DARK : Theme.LIGHT,
        colorScheme: scheme
      };
      const { textMuted } = mapNucleumAppearanceToUifnPalette(input);
      const tokens = mapNucleumAppearanceToUifnTokens(input);
      const schemeColors: Record<string, string | undefined> = scheme.colors;
      const mutedShades = ["fgs3", "fgs2"].map((slot) =>
        normalizeNucleumColorToUifnColor(schemeColors[slot], "#010203")
      );

      expect(mutedShades).toContain(textMuted);
      expect(tokens["--uifn-color-text-muted"]).toBe(textMuted);
      expect(tokens["--uifn-color-text-muted"]).not.toBe(
        tokens["--uifn-color-text-primary"]
      );
      expect(
        measureContrast(
          tokens["--uifn-color-text-muted"],
          tokens["--uifn-color-surface-canvas"]
        )
      ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    }
  );

  it("falls back to DEFAULT_UIFN_FONT_FAMILY when typeface input is unsafe or invalid", () => {
    const tokens = mapNucleumAppearanceToUifnTokens({
      theme: Theme.LIGHT,
      colorScheme: lightBlueScheme,
      typeface: 'BadFont; --colors-bgs1: black'
    });
    expect(tokens["--uifn-typography-family-sans"]).toBe(
      DEFAULT_UIFN_FONT_FAMILY
    );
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

  it("mounts, updates, and unmounts scoped tokens via mountTheme without mutating app chrome", async () => {
    const { unmount } = render(UifnThemeBoundary);
    const boundary = screen.getByTestId("uifn-theme-boundary");

    expect(boundary.getAttribute("data-uifn-theme-boundary")).toBe("true");
    await waitFor(() =>
      expect(boundary.getAttribute("data-uifn-theme")).toBe(
        `${DEFAULT_UIFN_THEME_NAME}-light`
      )
    );

    for (const tokenName of firstPartyLightKeys) {
      expect(boundary.style.getPropertyValue(tokenName)).toBeTruthy();
      expect(document.documentElement.style.getPropertyValue(tokenName)).toBe(
        ""
      );
      expect(document.body.style.getPropertyValue(tokenName)).toBe("");
    }
    expect(boundary.style.getPropertyValue("--uifn-color-surface-canvas")).toBe(
      normalizeNucleumColorToUifnColor(lightBlueScheme.colors.bgs1, "#ffffff")
    );
    expect(boundary.style.getPropertyValue("--uifn-color-text-primary")).toBe(
      normalizeNucleumColorToUifnColor(lightBlueScheme.colors.fgs1, "#000000")
    );
    expect(
      document.documentElement.style.getPropertyValue("--colors-bgs1")
    ).toBe("255 255 255");
    expect(
      document.documentElement.style.getPropertyValue("--colors-fgs1")
    ).toBe("51 51 51");
    expect(
      document.documentElement.style.getPropertyValue("--app-control-radius")
    ).toBe("6px");

    boundary.style.setProperty("--custom-wrapper-var", "preserve-me");

    appearance.switchTheme(Theme.DARK);
    await waitFor(() =>
      expect(boundary.getAttribute("data-uifn-theme")).toBe(
        `${DEFAULT_UIFN_THEME_NAME}-dark`
      )
    );
    expect(boundary.style.getPropertyValue("--uifn-color-surface-canvas")).toBe(
      normalizeNucleumColorToUifnColor(darkBlueScheme.colors.bgs1, "#000000")
    );
    expect(boundary.style.getPropertyValue("--uifn-color-text-primary")).toBe(
      normalizeNucleumColorToUifnColor(darkBlueScheme.colors.fgs1, "#ffffff")
    );
    expect(boundary.style.getPropertyValue("--custom-wrapper-var")).toBe(
      "preserve-me"
    );
    expect(
      document.documentElement.style.getPropertyValue("--colors-bgs1")
    ).toBe("255 255 255");
    expect(
      document.documentElement.style.getPropertyValue(
        "--uifn-color-surface-canvas"
      )
    ).toBe("");

    unmount();

    expect(boundary.getAttribute("data-uifn-theme")).toBeNull();
    for (const tokenName of firstPartyLightKeys) {
      expect(boundary.style.getPropertyValue(tokenName)).toBe("");
    }
    expect(boundary.style.getPropertyValue("--custom-wrapper-var")).toBe(
      "preserve-me"
    );
    expect(
      document.documentElement.style.getPropertyValue("--colors-bgs1")
    ).toBe("255 255 255");
    expect(
      document.documentElement.style.getPropertyValue("--app-control-radius")
    ).toBe("6px");
  });

  it("restores pre-existing inline --uifn-* values and data-uifn-theme attribute on unmount", () => {
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-uifn-theme", "prior-theme");
    wrapper.style.setProperty("--uifn-color-surface-canvas", "#123456");
    wrapper.style.setProperty("--uifn-radius-md", "2px");
    wrapper.style.setProperty("--custom-host-var", "keep");
    document.body.appendChild(wrapper);

    try {
      const mountedLight = mountTheme(
        createNucleumUifnTheme({
          theme: Theme.LIGHT,
          colorScheme: lightBlueScheme,
          appStyle: AppStyle.Boxed
        }),
        { root: wrapper }
      );
      expect(wrapper.getAttribute("data-uifn-theme")).toBe(
        `${DEFAULT_UIFN_THEME_NAME}-light`
      );
      expect(wrapper.style.getPropertyValue("--uifn-color-surface-canvas")).toBe(
        normalizeNucleumColorToUifnColor(lightBlueScheme.colors.bgs1, "#ffffff")
      );
      expect(wrapper.style.getPropertyValue("--uifn-radius-md")).toBe(
        resolveAppStyleTokens(AppStyle.Boxed)["--app-control-radius"]
      );
      expect(wrapper.style.getPropertyValue("--uifn-color-info-solid")).toBeTruthy();
      expect(
        document.documentElement.style.getPropertyValue(
          "--uifn-color-surface-canvas"
        )
      ).toBe("");

      mountedLight.unmount();

      expect(wrapper.getAttribute("data-uifn-theme")).toBe("prior-theme");
      expect(wrapper.style.getPropertyValue("--uifn-color-surface-canvas")).toBe(
        "#123456"
      );
      expect(wrapper.style.getPropertyValue("--uifn-radius-md")).toBe("2px");
      expect(wrapper.style.getPropertyValue("--uifn-color-info-solid")).toBe(
        ""
      );
      expect(wrapper.style.getPropertyValue("--custom-host-var")).toBe("keep");
    } finally {
      wrapper.remove();
    }
  });

  it("falls back to named defaults when passed a null appearance override", async () => {
    render(UifnThemeBoundary, {
      props: {
        appearance: null,
        testId: "fallback-boundary"
      }
    });
    const boundary = screen.getByTestId("fallback-boundary");

    await waitFor(() =>
      expect(boundary.getAttribute("data-uifn-theme")).toBe(
        `${DEFAULT_UIFN_THEME_NAME}-${DEFAULT_UIFN_THEME_MODE}`
      )
    );
    expect(boundary.style.getPropertyValue("--uifn-color-surface-canvas")).toBe(
      normalizeNucleumColorToUifnColor(DEFAULT_UIFN_LIGHT_COLORS.bgs1, "#ffffff")
    );
    expect(
      boundary.style.getPropertyValue("--uifn-typography-family-sans")
    ).toBe(DEFAULT_UIFN_FONT_FAMILY);
  });
});
