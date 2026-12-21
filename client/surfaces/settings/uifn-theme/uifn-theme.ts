import {
  Theme,
  type ColorScheme,
  type ColorSchemeColors
} from "@21n/theme/appearance.type";
import { AppStyle } from "@21n/theme/app-style";
import { resolveIfActiveFgFg } from "@21n/theme/color-presentation";
import {
  DEFAULT_TYPEFACE,
  resolveModeAppStyle,
  resolveModeTypeface,
  type AppearanceModeFields
} from "@nucleum/shared-state/appearance/appearance-mode";

/** Theme polarity supported by the UIfn token bridge. */
export type UifnThemeMode = Theme;

/** Color palette keys read from a Nucleum color scheme, including extended depth and border shades. */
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

/** Default theme mode used when the incoming appearance theme is missing or unrecognized. */
export const DEFAULT_UIFN_THEME_MODE: UifnThemeMode = Theme.LIGHT;

/** Default light palette aligned with Nucleum's default light color scheme (`clean_tidyblue_light`). */
export const DEFAULT_UIFN_LIGHT_COLORS = {
  bgs1: "hsl(0 0% 100%)",
  bgs2: "hsl(228 26% 98%)",
  bgs3: "hsl(228 26% 95%)",
  bgs4: "hsl(228 26% 93%)",
  bgs5: "hsl(228 26% 90%)",
  fgs1: "hsl(0 0% 20%)",
  fgs2: "hsl(0 0% 33%)",
  fgs3: "hsl(0 0% 50%)",
  fgs4: "hsl(0 0% 65%)",
  brs1: "hsl(228 26% 97%)",
  brs2: "hsl(228 26% 95%)",
  brs3: "hsl(228 26% 90%)",
  aps1: "hsl(217 72% 52%)",
  aps2: "hsl(217 59% 89%)",
  ars1: "hsl(0 89% 71%)",
  ars2: "hsl(0 89% 90%)",
  ass1: "hsl(37 72% 52%)",
  ass2: "hsl(37 72% 80%)",
  ags1: "hsl(151 66% 42%)",
  ags2: "hsl(151 45% 85%)"
} as const;

/** Default dark palette aligned with Nucleum's default dark color scheme (`clean_tidyblue_dark`). */
export const DEFAULT_UIFN_DARK_COLORS: Record<
  keyof typeof DEFAULT_UIFN_LIGHT_COLORS,
  string
> = {
  bgs1: "hsl(228 26% 11%)",
  bgs2: "hsl(229 19% 15%)",
  bgs3: "hsl(229 19% 18%)",
  bgs4: "hsl(229 19% 23%)",
  bgs5: "hsl(229 14% 29%)",
  fgs1: "hsl(0 0% 95%)",
  fgs2: "hsl(0 0% 79%)",
  fgs3: "hsl(0 0% 65%)",
  fgs4: "hsl(0 0% 55%)",
  brs1: "hsl(228 26% 15%)",
  brs2: "hsl(229 19% 21%)",
  brs3: "hsl(229 19% 25%)",
  aps1: "hsl(217 72% 52%)",
  aps2: "hsl(217 72% 20%)",
  ars1: "hsl(0 89% 71%)",
  ars2: "hsl(0 89% 90%)",
  ass1: "hsl(37 72% 52%)",
  ass2: "hsl(37 72% 80%)",
  ags1: "hsl(151 66% 42%)",
  ags2: "hsl(151 45% 85%)"
} as const;

/** Required color slots used as fallback defaults when appearance data is missing or partial. */
export type UifnFallbackColors = Record<
  keyof typeof DEFAULT_UIFN_LIGHT_COLORS,
  string
>;

/** Default sans-serif font stack used when no typeface is configured in appearance preferences. */
export const DEFAULT_UIFN_FONT_FAMILY = `${DEFAULT_TYPEFACE}, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

/** Default monospace font stack matching UIfn's foundational token contract. */
export const DEFAULT_UIFN_MONO_FONT_FAMILY =
  '"SFMono-Regular", Consolas, "Liberation Mono", monospace';

const UNSAFE_CSS_VALUE_PATTERN = /[;{}\r\n]/;

const RADIUS_BY_APP_STYLE = {
  [AppStyle.Boxed]: {
    "--uifn-radius-sm": "4px",
    "--uifn-radius-md": "6px",
    "--uifn-radius-lg": "8px",
    "--uifn-radius-xl": "12px",
    "--uifn-radius-full": "9999px"
  },
  [AppStyle.Semi]: {
    "--uifn-radius-sm": "4px",
    "--uifn-radius-md": "6px",
    "--uifn-radius-lg": "10px",
    "--uifn-radius-xl": "12px",
    "--uifn-radius-full": "9999px"
  },
  [AppStyle.Rounded]: {
    "--uifn-radius-sm": "6px",
    "--uifn-radius-md": "10px",
    "--uifn-radius-lg": "14px",
    "--uifn-radius-xl": "16px",
    "--uifn-radius-full": "9999px"
  }
} as const;

const ELEVATION_BY_MODE = {
  [Theme.LIGHT]: {
    "--uifn-elevation-shadow-sm": "0 1px 2px rgb(15 23 42 / 8%)",
    "--uifn-elevation-shadow-md": "0 8px 24px rgb(15 23 42 / 10%)",
    "--uifn-elevation-shadow-lg": "0 18px 48px rgb(15 23 42 / 16%)",
    "--uifn-elevation-shadow-overlay": "0 28px 90px rgb(15 23 42 / 24%)"
  },
  [Theme.DARK]: {
    "--uifn-elevation-shadow-sm": "0 1px 2px rgb(0 0 0 / 28%)",
    "--uifn-elevation-shadow-md": "0 8px 24px rgb(0 0 0 / 36%)",
    "--uifn-elevation-shadow-lg": "0 18px 48px rgb(0 0 0 / 48%)",
    "--uifn-elevation-shadow-overlay": "0 28px 90px rgb(0 0 0 / 60%)"
  }
} as const;

const STATIC_FOUNDATION_TOKENS = {
  "--uifn-density-compact": "0.875",
  "--uifn-density-comfortable": "1",
  "--uifn-density-spacious": "1.125",
  "--uifn-motion-duration-fast": "120ms",
  "--uifn-motion-duration-normal": "180ms",
  "--uifn-motion-duration-slow": "260ms",
  "--uifn-motion-easing-standard": "cubic-bezier(0.2, 0, 0, 1)",
  "--uifn-motion-easing-entrance": "cubic-bezier(0, 0, 0.2, 1)",
  "--uifn-motion-easing-exit": "cubic-bezier(0.4, 0, 1, 1)",
  "--uifn-typography-family-mono": DEFAULT_UIFN_MONO_FONT_FAMILY,
  "--uifn-typography-size-xs": "0.75rem",
  "--uifn-typography-size-sm": "0.8125rem",
  "--uifn-typography-size-md": "0.875rem",
  "--uifn-typography-size-lg": "1rem",
  "--uifn-typography-size-xl": "1.125rem",
  "--uifn-typography-lineHeight-tight": "1.2",
  "--uifn-typography-lineHeight-normal": "1.45",
  "--uifn-typography-lineHeight-relaxed": "1.65",
  "--uifn-typography-weight-regular": "400",
  "--uifn-typography-weight-medium": "500",
  "--uifn-typography-weight-semibold": "650",
  "--uifn-typography-weight-bold": "700",
  "--uifn-space-1": "0.25rem",
  "--uifn-space-2": "0.5rem",
  "--uifn-space-3": "0.75rem",
  "--uifn-space-4": "1rem",
  "--uifn-space-5": "1.25rem",
  "--uifn-space-6": "1.5rem",
  "--uifn-space-8": "2rem",
  "--uifn-space-12": "3rem",
  "--uifn-control-size-sm": "2rem",
  "--uifn-control-size-md": "2.5rem",
  "--uifn-control-size-lg": "3rem",
  "--uifn-control-gap-sm": "0.375rem",
  "--uifn-control-gap-md": "0.5rem",
  "--uifn-control-gap-lg": "0.75rem",
  "--uifn-border-width-hairline": "0.5px",
  "--uifn-border-width-default": "1px",
  "--uifn-border-width-strong": "2px",
  "--uifn-icon-size-sm": "0.875rem",
  "--uifn-icon-size-md": "1rem",
  "--uifn-icon-size-lg": "1.25rem",
  "--uifn-icon-stroke-regular": "1.75",
  "--uifn-icon-stroke-strong": "2.25"
} as const;

function sanitizeCssValue(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed && !UNSAFE_CSS_VALUE_PATTERN.test(trimmed)
    ? trimmed
    : fallback;
}

function resolvePaletteColor(
  colors: NucleumBridgeColorPalette | null | undefined,
  key: keyof UifnFallbackColors,
  fallback: UifnFallbackColors,
  alternateKey?: keyof NucleumBridgeColorPalette
): string {
  const primary = sanitizeCssValue(colors?.[key], "");
  if (primary) return primary;
  if (alternateKey) {
    const alternate = sanitizeCssValue(colors?.[alternateKey], "");
    if (alternate) return alternate;
  }
  return fallback[key];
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
 * Maps Nucleum's current light or dark appearance state to a complete `--uifn-*` token dictionary
 * scoped for AuthFn and Superfunctions screens. Any missing appearance field falls back to a named constant.
 */
export function mapNucleumAppearanceToUifnTokens(
  input?: NucleumAppearanceInput | null
) {
  const mode = resolveUifnThemeMode(input);
  const isDark = mode === Theme.DARK;
  const fallback = isDark
    ? DEFAULT_UIFN_DARK_COLORS
    : DEFAULT_UIFN_LIGHT_COLORS;
  const colors = input?.colorScheme?.colors;

  const bgs1 = resolvePaletteColor(colors, "bgs1", fallback);
  const bgs2 = resolvePaletteColor(colors, "bgs2", fallback);
  const bgs3 = resolvePaletteColor(colors, "bgs3", fallback);
  const bgs4 = resolvePaletteColor(colors, "bgs4", fallback);
  const bgs5 = resolvePaletteColor(colors, "bgs5", fallback, "bgs4");
  const fgs1 = resolvePaletteColor(colors, "fgs1", fallback);
  const fgs2 = resolvePaletteColor(colors, "fgs2", fallback);
  const fgs3 = resolvePaletteColor(colors, "fgs3", fallback);
  const fgs4 = resolvePaletteColor(colors, "fgs4", fallback);
  const brs1 = resolvePaletteColor(colors, "brs1", fallback);
  const brs2 = resolvePaletteColor(colors, "brs2", fallback);
  const brs3 = resolvePaletteColor(colors, "brs3", fallback);
  const aps1 = resolvePaletteColor(colors, "aps1", fallback);
  const aps2 = resolvePaletteColor(colors, "aps2", fallback, "aps3");
  const ars1 = resolvePaletteColor(colors, "ars1", fallback);
  const ars2 = resolvePaletteColor(colors, "ars2", fallback, "ars3");
  const ass1 = resolvePaletteColor(colors, "ass1", fallback);
  const ass2 = resolvePaletteColor(colors, "ass2", fallback);
  const ags1 = resolvePaletteColor(colors, "ags1", fallback);
  const ags2 = resolvePaletteColor(colors, "ags2", fallback);

  const syntheticScheme: ColorScheme = {
    id: input?.colorScheme?.id ?? `uifn-fallback-${mode}`,
    label: mode,
    theme: "clean",
    tailwindSelector: "",
    colors: { bgs1, fgs1 },
    isDark,
    isActiveFgFg: input?.colorScheme?.isActiveFgFg ?? isDark,
    isNeverFgFg: input?.colorScheme?.isNeverFgFg ?? false
  };
  const accentContrast = resolveIfActiveFgFg(undefined, {
    colorScheme: syntheticScheme
  })
    ? fgs1
    : bgs1;

  const appStyle = resolveModeAppStyle(input ?? {}, mode);

  return {
    "--uifn-color-surface-canvas": bgs1,
    "--uifn-color-surface-raised": bgs2,
    "--uifn-color-surface-sunken": bgs3,
    "--uifn-color-surface-overlay": isDark ? bgs3 : bgs2,
    "--uifn-color-surface-depth-0": bgs1,
    "--uifn-color-surface-depth-1": bgs2,
    "--uifn-color-surface-depth-2": bgs3,
    "--uifn-color-surface-depth-3": bgs4,
    "--uifn-color-surface-depth-4": bgs5,
    "--uifn-color-text-primary": fgs1,
    "--uifn-color-text-secondary": fgs2,
    "--uifn-color-text-muted": fgs3,
    "--uifn-color-text-disabled": fgs4,
    "--uifn-color-border-subtle": brs1,
    "--uifn-color-border-default": brs2,
    "--uifn-color-border-strong": brs3,
    "--uifn-color-accent-solid": aps1,
    "--uifn-color-accent-subtle": aps2,
    "--uifn-color-accent-contrast": accentContrast,
    "--uifn-color-danger-solid": ars1,
    "--uifn-color-danger-subtle": ars2,
    "--uifn-color-danger-contrast": bgs1,
    "--uifn-color-warning-solid": ass1,
    "--uifn-color-warning-subtle": ass2,
    "--uifn-color-warning-contrast": isDark ? bgs1 : fgs1,
    "--uifn-color-success-solid": ags1,
    "--uifn-color-success-subtle": ags2,
    "--uifn-color-success-contrast": bgs1,
    ...RADIUS_BY_APP_STYLE[appStyle],
    ...STATIC_FOUNDATION_TOKENS,
    "--uifn-typography-family-sans": resolveFontFamily(input, mode),
    ...ELEVATION_BY_MODE[mode]
  };
}

/** Complete map of `--uifn-*` CSS custom properties to resolved CSS values. */
export type UifnTokenMap = ReturnType<typeof mapNucleumAppearanceToUifnTokens>;

/** Union of all canonical `--uifn-*` CSS custom property names emitted by the bridge. */
export type UifnTokenName = keyof UifnTokenMap;

/** Fallback token set derived from `DEFAULT_UIFN_THEME_MODE` and `DEFAULT_UIFN_LIGHT_COLORS`. */
export const DEFAULT_UIFN_TOKENS: Readonly<UifnTokenMap> = Object.freeze(
  mapNucleumAppearanceToUifnTokens(null)
);

/** Complete ordered list of canonical `--uifn-*` CSS custom properties emitted by the bridge. */
export const UIFN_TOKEN_NAMES: readonly UifnTokenName[] = Object.freeze(
  Object.keys(DEFAULT_UIFN_TOKENS) as UifnTokenName[]
);

/**
 * Serializes a `--uifn-*` token map into a scoped inline CSS declaration string suitable for a boundary element.
 */
export function formatUifnTokensStyle(tokens: UifnTokenMap): string {
  return UIFN_TOKEN_NAMES.map((name) => {
    const safeValue = sanitizeCssValue(tokens[name], DEFAULT_UIFN_TOKENS[name]);
    return `${name}:${safeValue};`;
  }).join("");
}
