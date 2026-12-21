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
import {
  DEFAULT_TYPEFACE,
  resolveModeAppStyle,
  resolveModeTypeface,
  type AppearanceModeFields
} from "@nucleum/shared-state/appearance/appearance-mode";

/** Theme polarity supported by the UIfn token bridge. */
export type UifnThemeMode = Theme;

/** Color palette keys read from a Nucleum color scheme, including extended border and danger shades. */
export type NucleumBridgeColorPalette = ColorSchemeColors & {
  bgs5?: string;
  brs4?: string;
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
  "bgs1", "bgs2", "bgs3", "fgs1", "fgs2", "fgs3",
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

/** Full pill radius value applied to `--uifn-radius-full`. */
export const UIFN_FULL_RADIUS = "9999px";

/** Minimum WCAG AA contrast ratio required for readable UIfn text. */
export const UIFN_MIN_TEXT_CONTRAST = 4.5;

/** High-contrast light label fallback when no scheme color reaches minimum contrast. */
export const UIFN_LABEL_LIGHT = "#ffffff";

/** High-contrast dark label fallback when no scheme color reaches minimum contrast. */
export const UIFN_LABEL_DARK = "#000000";

const DISPLAY_CONTRAST_MARGIN = 0.01;
const UNSAFE_CSS_VALUE_PATTERN = /[;{}\r\n<>[\]\\!]|\/\*/;
const OPAQUE_HEX_PATTERN =
  /^#(?:([0-9a-f]{3})|([0-9a-f]{6})|([0-9a-f]{3})f|([0-9a-f]{6})ff)$/i;
const HSL_PATTERN =
  /^hsla?\(\s*(-?(?:\d+\.?\d*|\.\d+))(?:deg)?(?:[\s,]+)(\d+\.?\d*|\.\d+)%(?:[\s,]+)(\d+\.?\d*|\.\d+)%(?:\s*[,/]\s*(\d+\.?\d*|\.\d+)(%?))?\s*\)$/i;
const RGB_PATTERN =
  /^rgba?\(\s*(\d+\.?\d*|\.\d+)(%?)(?:[\s,]+)(\d+\.?\d*|\.\d+)(%?)(?:[\s,]+)(\d+\.?\d*|\.\d+)(%?)(?:\s*[,/]\s*(\d+\.?\d*|\.\d+)(%?))?\s*\)$/i;
const OKLCH_PATTERN =
  /^oklch\(\s*(?:[+-]?(?:\d+\.?\d*|\.\d+)%?|none)\s+(?:[+-]?(?:\d+\.?\d*|\.\d+)%?|none)\s+(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|grad|rad|turn)?|none)(?:\s*\/\s*(\d+\.?\d*|\.\d+)(%?))?\s*\)$/i;
const COLOR_SRGB_PATTERN =
  /^color\(\s*(srgb|srgb-linear)\s+([+-]?(?:\d+\.?\d*|\.\d+)|none)\s+([+-]?(?:\d+\.?\d*|\.\d+)|none)\s+([+-]?(?:\d+\.?\d*|\.\d+)|none)\s*\)$/i;

type RgbUnit = [number, number, number];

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

function rgbUnitToHex([r, g, b]: RgbUnit): string {
  const toByte = (channel: number) =>
    Math.round(Math.max(0, Math.min(1, channel)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function parseHslToRgbUnit(value: string): RgbUnit | null {
  const match = HSL_PATTERN.exec(value);
  if (!match || !isOpaqueAlpha(match[4], match[5])) return null;
  const hue = (((Number(match[1]) % 360) + 360) % 360) / 360;
  const saturation = Math.max(0, Math.min(100, Number(match[2]))) / 100;
  const lightness = Math.max(0, Math.min(100, Number(match[3]))) / 100;
  if (![hue, saturation, lightness].every(Number.isFinite)) return null;
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  const channel = (offset: number) => {
    const k = (offset + hue * 12) % 12;
    return Math.max(0, Math.min(1, lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)];
}

function parseRgbToRgbUnit(value: string): RgbUnit | null {
  const match = RGB_PATTERN.exec(value);
  if (!match || !isOpaqueAlpha(match[7], match[8])) return null;
  const pairs: readonly [number, string][] = [
    [Number(match[1]), match[2]],
    [Number(match[3]), match[4]],
    [Number(match[5]), match[6]]
  ];
  const unit: number[] = [];
  for (const [amount, pct] of pairs) {
    const limit = pct === "%" ? 100 : 255;
    if (!Number.isFinite(amount) || amount < 0 || amount > limit) return null;
    unit.push(amount / limit);
  }
  return [unit[0], unit[1], unit[2]];
}

function parseHexToRgbUnit(value: string): RgbUnit | null {
  const match = OPAQUE_HEX_PATTERN.exec(value);
  if (!match) return null;
  const raw = match[1] ?? match[2] ?? match[3] ?? match[4];
  const hex =
    raw.length === 3 ? raw.split("").map((ch) => `${ch}${ch}`).join("") : raw;
  return [
    Number.parseInt(hex.slice(0, 2), 16) / 255,
    Number.parseInt(hex.slice(2, 4), 16) / 255,
    Number.parseInt(hex.slice(4, 6), 16) / 255
  ];
}

function srgbToLuminance(rgb: readonly number[], isLinear: boolean): number {
  const [r, g, b] = isLinear
    ? rgb
    : rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function parseToSrgbLuminance(color: string): number | null {
  const trimmed = color.trim();
  const srgbMatch = COLOR_SRGB_PATTERN.exec(trimmed);
  if (srgbMatch) {
    const channels = [srgbMatch[2], srgbMatch[3], srgbMatch[4]].map((ch) =>
      ch === "none" ? 0 : Number(ch)
    );
    if (!channels.every((ch) => Number.isFinite(ch) && ch >= 0 && ch <= 1)) {
      return null;
    }
    return srgbToLuminance(channels, srgbMatch[1].toLowerCase() === "srgb-linear");
  }
  const unit =
    parseHexToRgbUnit(trimmed) ??
    parseHslToRgbUnit(trimmed) ??
    parseRgbToRgbUnit(trimmed);
  return unit ? srgbToLuminance(unit, false) : null;
}

/**
 * WCAG contrast ratio between two opaque CSS colors (`#hex`, `hsl()`, `rgb()`, or `color(srgb ...)`),
 * or `null` when either color is in another format.
 */
export function uifnContrastRatio(first: string, second: string): number | null {
  const a = parseToSrgbLuminance(first);
  const b = parseToSrgbLuminance(second);
  if (a === null || b === null) return null;
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function tryNormalizeOpaqueColor(value: unknown): string | null {
  const clean = sanitizeCssValue(value, "");
  if (!clean) return null;
  const hslOrRgb = parseHslToRgbUnit(clean) ?? parseRgbToRgbUnit(clean);
  if (hslOrRgb) return rgbUnitToHex(hslOrRgb);
  if (OPAQUE_HEX_PATTERN.test(clean)) return clean;
  const oklch = OKLCH_PATTERN.exec(clean);
  if (oklch && isOpaqueAlpha(oklch[1], oklch[2])) return clean;
  const srgb = COLOR_SRGB_PATTERN.exec(clean);
  if (srgb) {
    const channels = [srgb[2], srgb[3], srgb[4]].map((ch) =>
      ch === "none" ? 0 : Number(ch)
    );
    if (channels.every((ch) => Number.isFinite(ch) && ch >= 0 && ch <= 1)) {
      return clean;
    }
  }
  return null;
}

/**
 * Normalizes a Nucleum CSS color value into an opaque format accepted by `@uifn/theme/palette`
 * (`#rrggbb`, `oklch(...)`, or `color(srgb ...)`), falling back to the normalized fallback color
 * when the input is missing, translucent, malformed, or unsafe.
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

function isContrastSafe(foreground: string, background: string): boolean {
  const ratio = uifnContrastRatio(foreground, background);
  return ratio !== null && ratio >= UIFN_MIN_TEXT_CONTRAST + DISPLAY_CONTRAST_MARGIN;
}

function ensureReadableText(
  preferred: string,
  canvas: string,
  fallbackText: string
): string {
  const preferredRatio = uifnContrastRatio(preferred, canvas);
  if (
    preferredRatio === null ||
    preferredRatio >= UIFN_MIN_TEXT_CONTRAST + DISPLAY_CONTRAST_MARGIN
  ) {
    return preferred;
  }
  if (isContrastSafe(fallbackText, canvas)) return fallbackText;
  const onLight = uifnContrastRatio(UIFN_LABEL_LIGHT, canvas) ?? 0;
  const onDark = uifnContrastRatio(UIFN_LABEL_DARK, canvas) ?? 0;
  return onLight >= onDark ? UIFN_LABEL_LIGHT : UIFN_LABEL_DARK;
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
      xl: geometry["--app-panel-radius"],
      full: UIFN_FULL_RADIUS
    },
    fontFamily: { sans: resolveFontFamily(input, resolvedMode) }
  };
}

/**
 * Maps Nucleum appearance colors to a contrast-safe `@uifn/theme/palette` `ThemePalette`,
 * using named fallbacks from `colorschemes.json` whenever fields are missing or invalid.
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
  const bgs3 = pick("bgs3");
  const fgs2 = pick("fgs2");
  const fgs3 = pick("fgs3");
  const aps1 = pick("aps1");
  const aps2 = pick("aps2", "aps3");
  const fallbackText = normalizeNucleumColorToUifnColor(
    fallback.fgs1,
    isDark ? UIFN_LABEL_LIGHT : UIFN_LABEL_DARK
  );
  const text = ensureReadableText(pick("fgs1"), canvas, fallbackText);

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
  const accentText = accentTextCandidates.find((candidate) =>
    isContrastSafe(candidate, aps2)
  );

  const palette: ThemePalette = {
    canvas,
    text,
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

  if (isContrastSafe(text, bgs2)) {
    palette.surface = bgs2;
    palette.surfaceRaised = bgs2;
  }
  if (isContrastSafe(text, bgs3)) palette.surfaceMuted = bgs3;
  if (isContrastSafe(fgs3, canvas)) palette.textMuted = fgs3;
  else if (isContrastSafe(fgs2, canvas)) palette.textMuted = fgs2;
  if (accentText) palette.accentText = accentText;

  return palette;
}

const DEFAULT_LIGHT_PALETTE: Readonly<ThemePalette> = Object.freeze(
  mapNucleumAppearanceToUifnPalette(null, Theme.LIGHT)
);
const DEFAULT_DARK_PALETTE: Readonly<ThemePalette> = Object.freeze(
  mapNucleumAppearanceToUifnPalette(null, Theme.DARK)
);

/**
 * Builds a validated `@uifn/theme` `DesignTokenTheme` for Nucleum's current light or dark
 * appearance using `createThemeFromPalette`.
 */
export function createNucleumUifnTheme(input?: NucleumAppearanceInput | null) {
  const mode = resolveUifnThemeMode(input);
  const activePalette = mapNucleumAppearanceToUifnPalette(input, mode);
  const foundations = resolveUifnFoundations(input, mode);
  const safeFoundations: PaletteFoundations = {
    ...foundations,
    fontFamily: { sans: DEFAULT_UIFN_FONT_FAMILY }
  };
  const light = mode === Theme.LIGHT ? activePalette : DEFAULT_LIGHT_PALETTE;
  const dark = mode === Theme.DARK ? activePalette : DEFAULT_DARK_PALETTE;
  const attempts: ReadonlyArray<[ThemePalette, ThemePalette, PaletteFoundations]> = [
    [light, dark, foundations],
    [light, dark, safeFoundations],
    [DEFAULT_LIGHT_PALETTE, DEFAULT_DARK_PALETTE, safeFoundations]
  ];

  for (const [lightPal, darkPal, candidateFoundations] of attempts) {
    try {
      const built = createThemeFromPalette({
        name: DEFAULT_UIFN_THEME_NAME,
        light: lightPal,
        dark: darkPal,
        foundations: candidateFoundations
      });
      return mode === Theme.DARK ? built.dark : built.light;
    } catch {
      continue;
    }
  }
  const built = createThemeFromPalette({
    name: DEFAULT_UIFN_THEME_NAME,
    light: DEFAULT_LIGHT_PALETTE,
    dark: DEFAULT_DARK_PALETTE
  });
  return mode === Theme.DARK ? built.dark : built.light;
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
