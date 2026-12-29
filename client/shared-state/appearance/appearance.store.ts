import { get, writable } from "svelte/store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { AppSkin, Theme, type ColorScheme } from "@21n/theme/appearance.type";
import { AppStyle, resolveAppStyle } from "@21n/theme/app-style";
import { FrameTone, resolveFrameTone } from "@21n/theme/frame-tone";
import {
  resolveDarkAppStyle,
  resolveModeAppStyle
} from "@nucleum/shared-state/appearance/appearance-mode";
import type {
  AppearanceStore,
  PendingTypeface,
  TypefacePreference
} from "@nucleum/shared-state/appearance/appearance.type";
import colorSchemes from "@21n/theme/colorschemes.json";
import { StoreDataType } from "@nucleum/schema/legacy/store-data-type.enum";
import { dispatchCustomEvent } from "@21n/shared-utils/dom-events";
import {
  persistLocally,
  retrieveLocally
} from "@nucleum/persistence/legacy-local-storage";
import type { UserAppearanceSettings } from "@nucleum/shared-state/preferences/user-preferences.type";
import { GlobalEvent } from "@nucleum/shared-state/events/event.enum";
import type { JsonValue } from "@nucleum/persistence/json.type";
import { syncElementAppearance } from "@21n/ui/environment/element-environment.store";
const defaultLightColorSchemeId = "colorscheme:clean_tidyblue_light";
// const defaultDarkColorSchemeId = "colorscheme:clean_tidyblue_dark";
const defaultDarkColorSchemeId = "colorscheme:clean_tidyblue_dark";

export const fallBackTypefaceString =
  "Sen, Sen Variable, Space Grotesk, Hanken Grotesk, Hanken Grotesk Variable, Nunito, Teachers, Montserrat, Proxima Nova,  Poppins, Noto Sans";

type AppearanceState = Omit<AppearanceStore, "get">;

const seedAppearance: AppearanceState = {
  id: Resource.appearance,
  dataType: StoreDataType.NA,
  theme: Theme.LIGHT,
  isSyncWithSystem: true,
  userThemeSetting: Theme.LIGHT,
  systemTheme: Theme.LIGHT,
  lightColorSchemeId: defaultLightColorSchemeId,
  darkColorSchemeId: defaultDarkColorSchemeId,
  colorScheme:
    colorSchemes.find((cs) => cs.id == defaultLightColorSchemeId) ??
    colorSchemes[0],
  accessibilitySizingFactor: 1,
  appStyle: AppStyle.Boxed,
  frameTone: FrameTone.Match,
  darkAppStyle: null
};
const cachedAppearance = retrieveLocally(
  Resource.appearance
) as AppearanceState | null;

export const appearance = initAppearanceStore();
appearance.subscribe((value) =>
  syncElementAppearance({
    colorScheme: value.colorScheme,
    appStyle: resolveModeAppStyle(value, value.theme)
  })
);

function initAppearanceStore() {
  const defaultData = {
    ...seedAppearance,
    ...(cachedAppearance ?? {})
  };
  const { subscribe, set, update } = writable<AppearanceState>(defaultData);

  const cache = (store: AppearanceState) => {
    persistLocally(Resource.appearance, {
      ...store,
      pendingTypefaces: undefined
    } as unknown as JsonValue);
  };

  const persist = (store: AppearanceState) => {
    dispatchCustomEvent(GlobalEvent.PERSIST_APPEARANCE_USER, {
      isSyncWithSystem: store.isSyncWithSystem,
      lightColorSchemeId: store.lightColorSchemeId.toString(),
      darkColorSchemeId: store.darkColorSchemeId.toString(),
      userThemeSetting: store.userThemeSetting,
      appStyle: resolveAppStyle(store.appStyle),
      frameTone: resolveFrameTone(store.frameTone),
      darkAppStyle: resolveDarkAppStyle(store.darkAppStyle)
    });
    cache(store);
  };

  const switchTheme = (theme: Theme, a: AppearanceState) => {
    let modified = { ...a, theme };
    if (theme === Theme.LIGHT) {
      if (!a.lightColorSchemeId && a.darkColorSchemeId) {
        a.lightColorSchemeId =
          colorSchemes.find((x) =>
            x.label.includes(a.darkColorSchemeId.split("_")[1])
          )?.id ?? defaultLightColorSchemeId;
      } else if (!a.lightColorSchemeId) {
        a.lightColorSchemeId = defaultLightColorSchemeId;
      }
      modified.colorScheme =
        (colorSchemes.find(
          (cs) => cs.id == a.lightColorSchemeId
        ) as ColorScheme) ?? colorSchemes[0];
    }
    if (theme === Theme.DARK) {
      if (!a.darkColorSchemeId && a.lightColorSchemeId) {
        a.darkColorSchemeId =
          colorSchemes.find((x) =>
            x.label.includes(a.lightColorSchemeId.split("_")[1])
          )?.id ?? defaultDarkColorSchemeId;
      } else if (!a.darkColorSchemeId) {
        a.darkColorSchemeId = defaultDarkColorSchemeId;
      }
      modified.colorScheme =
        (colorSchemes.find(
          (cs) => cs.id == a.darkColorSchemeId
        ) as ColorScheme) ?? colorSchemes[0];
    }
    // console.log("switching theme", { x: theme, modified });
    return modified;
  };

  return {
    subscribe,
    set,
    update,
    syncAppearanceFromCloud: (x: UserAppearanceSettings) => {
      update((a) => {
        let modified: AppearanceState = {
          ...a,
          lightColorSchemeId: x.lightColorSchemeId.toString(),
          darkColorSchemeId: x.darkColorSchemeId.toString(),
          isSyncWithSystem: x.isSyncWithSystem,
          userThemeSetting: x.userThemeSetting,
          appStyle: resolveAppStyle(x.appStyle),
          frameTone: resolveFrameTone(x.frameTone),
          darkAppStyle: resolveDarkAppStyle(x.darkAppStyle)
        };
        const currentTheme = modified.isSyncWithSystem
          ? modified.systemTheme
          : modified.userThemeSetting;
        modified = switchTheme(currentTheme, modified);
        cache(modified);
        return modified;
      });
    },

    // rename to setAppearance
    setTheme: (skin: AppSkin, colorSchemeId: string) => {
      let cs = colorSchemes.find((cs) => cs.id == colorSchemeId);
      if (!cs) cs = colorSchemes[0];
      if (!cs) return;
      update((a) => {
        const modified = { ...a, skin, colorScheme: cs as ColorScheme };
        persist(modified);
        return modified;
      });
    },

    setColorScheme: (colorSchemeId: string) => {
      let cs = colorSchemes.find((cs) => cs.id == colorSchemeId);
      if (!cs) return;
      update((a) => {
        let modified: AppearanceState = { ...a };
        if (!cs.isDark) modified.lightColorSchemeId = colorSchemeId;
        else modified.darkColorSchemeId = colorSchemeId;
        const activeTheme = modified.isSyncWithSystem
          ? modified.systemTheme
          : modified.userThemeSetting;
        modified = switchTheme(activeTheme, modified);
        persist(modified);
        return modified;
      });
    },

    /**
     * Sets the light and dark colour schemes together, as picking a scheme
     * family does. A missing or unknown id, or a light scheme given as the
     * dark one (or the reverse), keeps that variant unchanged.
     */
    setColorSchemePair: (lightId?: string, darkId?: string) => {
      const isVariant = (id: string | undefined, isDark: boolean) =>
        !!id &&
        colorSchemes.some((cs) => cs.id == id && !!cs.isDark === isDark);
      const isLight = isVariant(lightId, false);
      const isDark = isVariant(darkId, true);
      if (!isLight && !isDark) return;
      update((a) => {
        let modified: AppearanceState = { ...a };
        if (isLight && lightId) modified.lightColorSchemeId = lightId;
        if (isDark && darkId) modified.darkColorSchemeId = darkId;
        const activeTheme = modified.isSyncWithSystem
          ? modified.systemTheme
          : modified.userThemeSetting;
        modified = switchTheme(activeTheme, modified);
        persist(modified);
        return modified;
      });
    },

    modifyUserThemeSetting: (theme: Theme) => {
      update((a) => {
        let modified: AppearanceState = { ...a, userThemeSetting: theme };
        if (!a.isSyncWithSystem) {
          modified = switchTheme(theme, modified);
        } else {
          modified = switchTheme(a.systemTheme, modified);
        }
        persist(modified);
        return modified;
      });
    },

    modifySyncWithSystem: (isSync: boolean) => {
      update((a) => {
        let modified = { ...a, isSyncWithSystem: isSync };
        if (isSync) {
          modified = switchTheme(a.systemTheme, modified);
        } else {
          modified = switchTheme(a.userThemeSetting, modified);
        }
        persist(modified);
        return modified;
      });
    },

    /**
     * Sets the system theme in appearance store to either light or dark based on `prefers-color-scheme: dark` media query and updates color scheme accordingly.
     * @param isDark boolean value to set the system theme to dark or light
     */
    setSystemTheme: (isDark: boolean) => {
      const current = get(appearance);
      const theme = isDark ? Theme.DARK : Theme.LIGHT;
      if (current.systemTheme === theme) return;
      update((a) => {
        let modified: AppearanceState = { ...a, systemTheme: theme };
        if (a.isSyncWithSystem) {
          modified = switchTheme(theme, modified);
        }
        persist(modified);
        return modified;
      });
    },

    /** Replaces the font pick that waits to be confirmed; without a pick, cancels it. */
    setPendingTypeface: (preference: TypefacePreference, pick?: PendingTypeface) => {
      update((a) => ({
        ...a,
        pendingTypefaces: { ...a.pendingTypefaces, [preference]: pick }
      }));
    },

    /** Changes the shape of the application chrome and syncs it to the account. */
    setAppStyle: (style: AppStyle) => {
      update((a) => {
        const modified = { ...a, appStyle: resolveAppStyle(style) };
        persist(modified);
        return modified;
      });
    },

    /**
     * Sets dark mode's own app style and syncs it to the account; null makes
     * dark mode follow the shared style again.
     */
    setDarkAppStyle: (style: AppStyle | null) => {
      update((a) => {
        const modified = { ...a, darkAppStyle: resolveDarkAppStyle(style) };
        persist(modified);
        return modified;
      });
    },

    /** Sets the frame tone used in light mode and syncs it to the account. */
    setFrameTone: (tone: FrameTone) => {
      update((a) => {
        const modified = { ...a, frameTone: resolveFrameTone(tone) };
        persist(modified);
        return modified;
      });
    },

    switchTheme: (theme: Theme) => {
      update((a) => {
        const modified = switchTheme(theme, a);
        persist(modified);
        return modified;
      });
    }
  };
}

export default appearance;
