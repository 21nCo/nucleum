import type { AppSkin, Theme, ColorScheme } from "@21n/theme/appearance.type";
import type { AppStyle } from "@21n/theme/app-style";
import type { FrameTone } from "@21n/theme/frame-tone";

import type { IStore } from "@nucleum/datafn/observable-store.type";

/** The light/shared or dark font preference a picker updates. */
export type TypefacePreference = "typeface" | "darkTypeface";

/**
 * A font pick that waits until its files and the preference are saved.
 * `saved` holds the choice that stays marked while the preference is written;
 * a pick that replaces this one during the write shares it.
 */
export type PendingTypeface = { family: string; saved?: { family: string } };

export type AppearanceStore = Omit<IStore, "get"> & {
  get?: IStore["get"];
  /**
   * @deprecated Use userPreferences.appearance.skin directly instead
   */
  skin?: AppSkin;
  theme: Theme;
  colorScheme: ColorScheme;
  lightColorSchemeId: string;
  darkColorSchemeId: string;
  userThemeSetting: Theme;
  isSyncWithSystem: boolean;
  systemTheme: Theme;
  /** Shape of the application chrome; boxed when absent. */
  appStyle?: AppStyle;
  /** Frame (side and top bar) tone in light mode; matches the scheme when absent. */
  frameTone?: FrameTone;
  /** App style in dark mode; null or absent follows `appStyle`. */
  darkAppStyle?: AppStyle | null;
  /** The latest unconfirmed font pick per preference; never saved. */
  pendingTypefaces?: Partial<Record<TypefacePreference, PendingTypeface>>;
  /**
   * @deprecated Use userPreferences.appearance?.typeface directly instead
   */
  typeface?: string;
  /**
   * @deprecated Use userPreferences.accessibilitySizingFactor directly instead
   */
  accessibilitySizingFactor: number;
};
