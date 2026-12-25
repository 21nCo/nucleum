import { themeToVars } from "@uifn/theme";
import {
  createThemeFromPalette,
  type PaletteFoundations,
  type ThemePalette
} from "@uifn/theme/palette";
import {
  Theme,
  type ColorScheme,
  type ColorSchemeColors
} from "@21n/theme/appearance.type";
import { resolveAppStyleTokens } from "@21n/theme/app-style";
import colorSchemes from "@21n/theme/colorschemes.json";
import { resolveIfActiveFgFg } from "@21n/theme/color-presentation";
import { toRgbTriplet } from "@21n/theme/frame-palette.js";
import {
  DEFAULT_TYPEFACE,
  resolveModeAppStyle,
  resolveModeTypeface,
  type AppearanceModeFields
} from "@nucleum/shared-state/appearance/appearance-mode";

/** Theme polarity supported by the UIfn token bridge. */
export type UifnThemeMode = Theme;

/** Color palette keys read from a Nucleum color scheme, including the extended danger shade. */
export type NucleumBridgeColorPalette = ColorSchemeColors & {
  ars3?: string;
};

/** Subset of Nucleum color scheme metadata required to derive `--uifn-*` tokens. */
export type NucleumBridgeColorScheme = Pick<
  ColorScheme,
  "isDark" | "isActiveFgFg" | "isNeverFgFg"
> & {
  id?: string;
  colors?: NucleumBridgeColorPalette | null;
};

/** Appearance inputs accepted by the Nucleum-to-UIfn token bridge. */
export type NucleumAppearanceInput = AppearanceModeFields & {
  theme?: Theme | string | null;
  colorScheme?: Partial<NucleumBridgeColorScheme> | null;
  fallbackTypeface?: string | null;
};

/** Theme name prefix passed to `@uifn/theme` `createThemeFromPalette`. */
export const DEFAULT_UIFN_THEME_NAME = "nucleum";

/** Default theme mode used when the incoming appearance theme is missing or unrecognized. */
export const DEFAULT_UIFN_THEME_MODE: UifnThemeMode = Theme.LIGHT;

/** Nucleum color scheme whose colors fill missing light appearance values. */
export const DEFAULT_UIFN_LIGHT_COLOR_SCHEME_ID =
  "colorscheme:clean_tidyblue_light";

/** Nucleum color scheme whose colors fill missing dark appearance values. */
export const DEFAULT_UIFN_DARK_COLOR_SCHEME_ID =
  "colorscheme:clean_tidyblue_dark";

const FALLBACK_COLOR_KEYS = [
  "bgs1", "bgs2", "bgs3", "fgs1", "fgs2",
  "brs2", "brs3", "aps1", "aps2", "ars1", "ars2",
  "ass1", "ass2", "ags1", "ags2"
] as const;

/** Color slot read from a Nucleum color scheme by the bridge. */
export type UifnFallbackColorKey = (typeof FALLBACK_COLOR_KEYS)[number];

/** Required color slots used as fallback defaults when appearance data is missing or partial. */
export type UifnFallbackColors = Readonly<Record<UifnFallbackColorKey, string>>;

function readFallbackPalette(schemeId: string): UifnFallbackColors {
  const scheme = (
    colorSchemes as Array<{ id: string; colors: Record<string, string | undefined> }>
  ).find((candidate) => candidate.id === schemeId);
  const palette = {} as Record<UifnFallbackColorKey, string>;
  for (const key of FALLBACK_COLOR_KEYS) {
    const value = scheme?.colors[key];
    if (!value) {
      throw new Error(`Nucleum color scheme ${schemeId} has no ${key} color`);
    }
    palette[key] = value;
  }
  return Object.freeze(palette);
}

/** Light palette read from the default light Nucleum color scheme (`clean_tidyblue_light`). */
export const DEFAULT_UIFN_LIGHT_COLORS: UifnFallbackColors =
  readFallbackPalette(DEFAULT_UIFN_LIGHT_COLOR_SCHEME_ID);

/** Dark palette read from the default dark Nucleum color scheme (`clean_tidyblue_dark`). */
export const DEFAULT_UIFN_DARK_COLORS: UifnFallbackColors =
  readFallbackPalette(DEFAULT_UIFN_DARK_COLOR_SCHEME_ID);

/** Default sans-serif font stack used when no typeface is configured in appearance preferences. */
export const DEFAULT_UIFN_FONT_FAMILY = `${DEFAULT_TYPEFACE}, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

/** High-contrast light text used when `@uifn/theme` rejects every Nucleum text color. */
export const UIFN_LABEL_LIGHT = "#ffffff";

/** High-contrast dark text used when `@uifn/theme` rejects every Nucleum text color. */
export const UIFN_LABEL_DARK = "#000000";

const UNSAFE_CSS_VALUE_PATTERN = /[;{}\r\n<>[\]\\!]|\/\*/;
const OPAQUE_HEX_PATTERN = /^#(?:[0-9a-f]{3}f?|[0-9a-f]{6}(?:ff)?)$/i;
const HSL_COMMA_PATTERN =
  /^hsla?\(\s*(-?(?:\d+\.?\d*|\.\d+))(?:deg)?\s*,\s*(\d+\.?\d*|\.\d+)%\s*,\s*(\d+\.?\d*|\.\d+)%(?:\s*,\s*(\d+\.?\d*|\.\d+)(%?))?\s*\)$/i;
const HSL_SPACE_PATTERN =
  /^hsla?\(\s*(-?(?:\d+\.?\d*|\.\d+))(?:deg)?\s+(\d+\.?\d*|\.\d+)%\s+(\d+\.?\d*|\.\d+)%(?:\s*\/\s*(\d+\.?\d*|\.\d+)(%?))?\s*\)$/i;

/** Fraction digits that keep parsed HSL numbers out of exponent notation for `toRgbTriplet`. */
const HSL_FRACTION_DIGITS = 10;

function sanitizeCssValue(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed && !UNSAFE_CSS_VALUE_PATTERN.test(trimmed) ? trimmed : fallback;
}

function isOpaqueAlpha(rawValue: string | undefined, percent: string | undefined): boolean {
  if (rawValue === undefined) return true;
  const parsed = Number(rawValue);
  return Number.isFinite(parsed) && (percent === "%" ? parsed / 100 : parsed) >= 1;
}

function opaqueHslToHex(value: string): string | null {
  const match = HSL_COMMA_PATTERN.exec(value) ?? HSL_SPACE_PATTERN.exec(value);
  if (!match || !isOpaqueAlpha(match[4], match[5])) return null;
  const degrees = Number(match[1]);
  if (!Number.isFinite(degrees)) return null;
  const hue = (((degrees % 360) + 360) % 360).toFixed(HSL_FRACTION_DIGITS);
  const [saturation, lightness] = [match[2], match[3]].map((percent) =>
    Math.min(100, Number(percent)).toFixed(HSL_FRACTION_DIGITS)
  );
  const channels = toRgbTriplet(`hsl(${hue} ${saturation}% ${lightness}%)`).split(",");
  return `#${channels
    .map((channel) => Math.round(Number(channel)).toString(16).padStart(2, "0"))
    .join("")}`;
}

function tryNormalizeOpaqueColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return OPAQUE_HEX_PATTERN.test(trimmed) ? trimmed : opaqueHslToHex(trimmed);
}

/**
 * Normalizes a Nucleum color (`hsl()` in every shipped color scheme, or hex) into the opaque hex
 * format accepted by `@uifn/theme/palette`, falling back to the normalized fallback color when the
 * input is missing, translucent, malformed, or unsafe.
 */
export function normalizeNucleumColorToUifnColor(
  value: unknown,
  fallback: string
): string {
  const normalizedFallback = tryNormalizeOpaqueColor(fallback) ?? UIFN_LABEL_DARK;
  return tryNormalizeOpaqueColor(value) ?? normalizedFallback;
}

function resolvePaletteColor(
  colors: NucleumBridgeColorPalette | null | undefined,
  key: UifnFallbackColorKey,
  fallback: UifnFallbackColors,
  alternateKey?: keyof NucleumBridgeColorPalette
): string {
  return (
    tryNormalizeOpaqueColor(colors?.[key]) ??
    (alternateKey ? tryNormalizeOpaqueColor(colors?.[alternateKey]) : null) ??
    normalizeNucleumColorToUifnColor(fallback[key], UIFN_LABEL_DARK)
  );
}

function buildUifnTheme(
  palette: ThemePalette,
  mode: UifnThemeMode,
  foundations?: PaletteFoundations
) {
  const built = createThemeFromPalette({
    name: DEFAULT_UIFN_THEME_NAME,
    light: palette,
    dark: palette,
    foundations
  });
  return mode === Theme.DARK ? built.dark : built.light;
}

/** Whether `@uifn/theme` accepts the palette, including its own contrast validation. */
function isAcceptedPalette(palette: ThemePalette, mode: UifnThemeMode): boolean {
  try {
    buildUifnTheme(palette, mode);
    return true;
  } catch {
    return false;
  }
}

function resolveFontFamily(
  input: NucleumAppearanceInput | null | undefined,
  mode: UifnThemeMode
): string {
  const primary = sanitizeCssValue(
    input ? resolveModeTypeface(input, mode) : undefined,
    ""
  );
  if (!primary) return DEFAULT_UIFN_FONT_FAMILY;
  const fallbackStack = sanitizeCssValue(input?.fallbackTypeface, "");
  return `${primary}, ${fallbackStack || DEFAULT_UIFN_FONT_FAMILY}`;
}

/**
 * Resolves the UIfn theme mode (`light` or `dark`) from a Nucleum appearance payload.
 * Falls back to `DEFAULT_UIFN_THEME_MODE` when both `theme` and `colorScheme.isDark` are missing or invalid.
 */
export function resolveUifnThemeMode(
  input?: NucleumAppearanceInput | null
): UifnThemeMode {
  if (input?.theme === Theme.LIGHT || input?.theme === Theme.DARK) {
    return input.theme;
  }
  if (typeof input?.colorScheme?.isDark === "boolean") {
    return input.colorScheme.isDark ? Theme.DARK : Theme.LIGHT;
  }
  return DEFAULT_UIFN_THEME_MODE;
}

/**
 * Resolves `@uifn/theme/palette` foundational overrides (radius scale from `resolveAppStyleTokens`
 * and font stack from `resolveModeTypeface`) for a Nucleum appearance payload.
 */
export function resolveUifnFoundations(
  input?: NucleumAppearanceInput | null,
  mode?: UifnThemeMode
): PaletteFoundations {
  const resolvedMode = mode ?? resolveUifnThemeMode(input);
  const geometry = resolveAppStyleTokens(resolveModeAppStyle(input ?? {}, resolvedMode));
  return {
    radius: {
      sm: geometry["--app-control-radius"],
      md: geometry["--app-control-radius"],
      lg: geometry["--app-panel-radius"],
      xl: geometry["--app-panel-radius"]
    },
    fontFamily: { sans: resolveFontFamily(input, resolvedMode) }
  };
}

/**
 * Maps Nucleum appearance colors to a `@uifn/theme/palette` `ThemePalette`, using named fallbacks
 * from `colorschemes.json` whenever fields are missing or invalid. Text and surface colors are
 * offered to `createThemeFromPalette` one at a time and kept only when it accepts them, so the
 * package decides contrast and derives every role that is left out.
 */
export function mapNucleumAppearanceToUifnPalette(
  input?: NucleumAppearanceInput | null,
  mode?: UifnThemeMode
): ThemePalette {
  const resolvedMode = mode ?? resolveUifnThemeMode(input);
  const isDark = resolvedMode === Theme.DARK;
  const fallback = isDark ? DEFAULT_UIFN_DARK_COLORS : DEFAULT_UIFN_LIGHT_COLORS;
  const colors = input?.colorScheme?.colors;
  const pick = (key: UifnFallbackColorKey, alt?: keyof NucleumBridgeColorPalette) =>
    resolvePaletteColor(colors, key, fallback, alt);

  const canvas = pick("bgs1");
  const bgs2 = pick("bgs2");
  const aps1 = pick("aps1");
  const aps2 = pick("aps2", "aps3");
  const base = {
    canvas,
    accent: aps1,
    accentSoft: aps2,
    border: pick("brs2"),
    borderStrong: pick("brs3"),
    danger: pick("ars1"),
    dangerSoft: pick("ars2", "ars3"),
    warning: pick("ass1"),
    warningSoft: pick("ass2"),
    success: pick("ags1"),
    successSoft: pick("ags2"),
    info: aps1,
    infoSoft: aps2
  };
  const preferredText = pick("fgs1");
  const text =
    [
      preferredText,
      normalizeNucleumColorToUifnColor(fallback.fgs1, UIFN_LABEL_DARK),
      UIFN_LABEL_LIGHT,
      UIFN_LABEL_DARK
    ].find((candidate) => isAcceptedPalette({ ...base, text: candidate }, resolvedMode)) ??
    preferredText;

  const syntheticScheme: ColorScheme = {
    id: input?.colorScheme?.id ?? `uifn-fallback-${resolvedMode}`,
    label: resolvedMode,
    theme: "clean",
    tailwindSelector: "",
    colors: { bgs1: canvas, fgs1: text },
    isDark,
    isActiveFgFg: input?.colorScheme?.isActiveFgFg ?? isDark,
    isNeverFgFg: input?.colorScheme?.isNeverFgFg ?? false
  };
  const accentTextCandidates = resolveIfActiveFgFg(undefined, {
    colorScheme: syntheticScheme
  })
    ? [text, canvas]
    : [canvas, text];

  const optionalRoles: ReadonlyArray<readonly Partial<ThemePalette>[]> = [
    [{ surface: bgs2, surfaceRaised: bgs2 }],
    [{ surfaceMuted: pick("bgs3") }],
    [{ textMuted: pick("fgs2") }],
    accentTextCandidates.map((accentText) => ({ accentText }))
  ];
  return optionalRoles.reduce<ThemePalette>(
    (palette, candidates) => {
      const accepted = candidates
        .map((roles) => ({ ...palette, ...roles }))
        .find((candidate) => isAcceptedPalette(candidate, resolvedMode));
      return accepted ?? palette;
    },
    { ...base, text }
  );
}

/**
 * Builds a validated `@uifn/theme` `DesignTokenTheme` for Nucleum's current light or dark
 * appearance using `createThemeFromPalette`. A typeface the package rejects falls back to
 * `DEFAULT_UIFN_FONT_FAMILY`; colors it rejects fall back to the default palette of the mode.
 */
export function createNucleumUifnTheme(input?: NucleumAppearanceInput | null) {
  const mode = resolveUifnThemeMode(input);
  const foundations = resolveUifnFoundations(input, mode);
  const requestedPalette = mapNucleumAppearanceToUifnPalette(input, mode);
  const palette = isAcceptedPalette(requestedPalette, mode)
    ? requestedPalette
    : mapNucleumAppearanceToUifnPalette(null, mode);
  try {
    return buildUifnTheme(palette, mode, foundations);
  } catch {
    return buildUifnTheme(palette, mode, {
      ...foundations,
      fontFamily: { sans: DEFAULT_UIFN_FONT_FAMILY }
    });
  }
}

/** Complete map of `--uifn-*` CSS custom properties to resolved CSS values. */
export type UifnTokenMap = ReturnType<typeof themeToVars>;

/**
 * Maps Nucleum's current light or dark appearance state to the complete `@uifn/theme`
 * `--uifn-*` CSS variable map via `createThemeFromPalette` and `themeToVars`.
 */
export function mapNucleumAppearanceToUifnTokens(
  input?: NucleumAppearanceInput | null
): UifnTokenMap {
  return themeToVars(createNucleumUifnTheme(input));
}

/** Fallback token set derived from `DEFAULT_UIFN_THEME_MODE` and `DEFAULT_UIFN_LIGHT_COLORS`. */
export const DEFAULT_UIFN_TOKENS: Readonly<UifnTokenMap> = Object.freeze(
  mapNucleumAppearanceToUifnTokens(null)
);
