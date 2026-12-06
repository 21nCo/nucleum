import type { AppSkin, Theme, ColorScheme } from "@21n/theme/appearance.type";
import type { AppStyle } from "@21n/theme/app-style";
import type { FrameTone } from "@21n/theme/frame-tone";

import type { IStore } from "@nucleum/datafn/observable-store.type";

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
  /**
   * @deprecated Use userPreferences.appearance?.typeface directly instead
   */
  typeface?: string;
  /**
   * @deprecated Use userPreferences.accessibilitySizingFactor directly instead
   */
  accessibilitySizingFactor: number;
};
