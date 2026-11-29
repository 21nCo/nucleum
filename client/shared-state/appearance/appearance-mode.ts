import { Theme } from "@21n/theme/appearance.type";
import { AppStyle, resolveAppStyle } from "@21n/theme/app-style";

/** The font the app uses when none was picked, as the theme layer applies it. */
export const DEFAULT_TYPEFACE = "Twenty One Native";

/**
 * Settings that can differ between light and dark mode. The light values are
 * the shared ones; a dark value set to null (or left out) follows light.
 */
export type AppearanceModeFields = {
  appStyle?: AppStyle;
  darkAppStyle?: AppStyle | null;
  typeface?: string;
  darkTypeface?: string | null;
};

/** Narrows a stored dark app style: a known style, or null to follow light. */
export function resolveDarkAppStyle(value: unknown): AppStyle | null {
  return typeof value === "string" &&
    (Object.values(AppStyle) as string[]).includes(value)
    ? (value as AppStyle)
    : null;
}

/** Narrows a stored dark typeface: a name, or null to follow light. */
export function resolveDarkTypeface(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/** The app style shown in a theme: dark mode's own when set, else the shared one. */
export function resolveModeAppStyle(
  settings: Pick<AppearanceModeFields, "appStyle" | "darkAppStyle">,
  theme: Theme | undefined
): AppStyle {
  const dark =
    theme === Theme.DARK ? resolveDarkAppStyle(settings.darkAppStyle) : null;
  return dark ?? resolveAppStyle(settings.appStyle);
}

/** The typeface shown in a theme: dark mode's own when set, else the shared one. */
export function resolveModeTypeface(
  settings: Pick<AppearanceModeFields, "typeface" | "darkTypeface">,
  theme: Theme | undefined
): string | undefined {
  const dark =
    theme === Theme.DARK ? resolveDarkTypeface(settings.darkTypeface) : null;
  return dark ?? settings.typeface;
}
