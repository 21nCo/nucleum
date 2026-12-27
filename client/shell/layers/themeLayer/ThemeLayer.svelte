<svelte:options runes={true} />

<script lang="ts">
  import { resolveInterfaceRootSize } from "@nucleum/shared-state/preferences/interface-size";
  import type { Snippet } from "svelte";
  import { onMount } from "svelte";
  import { get } from "svelte/store";
  import "@21n/fonts";
  import "@21n/fonts/styles.css";
  import view from "@21n/ui/environment/view.store";
  import { AppSkin } from "@21n/theme/appearance.type";
  import { resolveFramePaletteAttribute } from "@21n/theme/frame-palette.js";
  import { resolveFrameTone } from "@21n/theme/frame-tone";
  import {
    DEFAULT_TYPEFACE,
    resolveDarkAppStyle,
    resolveModeAppStyle,
    resolveModeTypeface
  } from "@nucleum/shared-state/appearance/appearance-mode";
  import {
    isFeaturedTypeface,
    resolveDeviceTypefaceStack
  } from "@nucleum/shared-state/appearance/typeface";
  import colorSchemes from "@21n/theme/colorschemes.json";
  import {
    resolveAppStyle,
    resolveAppStyleTokens
  } from "@21n/theme/app-style";
  import { postDataToParent } from "@nucleum/client/runtime/embed/embed.utils";
  import appearance, {
    fallBackTypefaceString
  } from "@nucleum/shared-state/appearance/appearance.store";
  import ColorLayer from "@nucleum/shell/layers/themeLayer/ColorLayer.svelte";
  import GlassSkin from "@nucleum/shell/layers/themeLayer/GlassSkin.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import "@fontsource-variable/space-grotesk";
  import "@fontsource-variable/hanken-grotesk";
  import "@fontsource-variable/sen";
  import "@fontsource/noto-color-emoji";
  // Do not remove this import as it is required for the global css propagation in case of custom colors are absent - ex: PanelSwitcher
  import CustomColorPropagator from "@21n/ui/elements/style/CustomColorPropagator.svelte";
  import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
  import { EmbedDataMessage } from "@nucleum/client/runtime/embed/embedMessage.enum";
  import { generateGoogleFontsUrl } from "@nucleum/shell/layers/themeLayer/fonts.config";

  let {
    children,
    extensionContext = undefined,
    isInlineExtensionContext = false,
    isSheetContext = false
  }: {
    children?: Snippet;
    extensionContext?: string;
    isInlineExtensionContext?: boolean;
    isSheetContext?: boolean;
  } = $props();
  let fontFamily = $state("Avenir");
  let defaultRootFontSize = $state(16);
  let rootFontSize = $state(defaultRootFontSize + 0.6 * $view?.scale);
  let ref: HTMLDivElement;
  const defaultTypeface = DEFAULT_TYPEFACE;
  let typeface = $state(
    resolveModeTypeface(
      $userPreferences?.appearance ?? {},
      $appearance?.theme
    ) ?? defaultTypeface
  );
  const isDeviceTypeface = $derived(!isFeaturedTypeface(typeface));
  /**
   * Session replay records inline styles, so a device font reaches the page
   * through a style element that the recorder leaves out.
   */
  const deviceTypefaceRule = $derived.by(() => {
    if (!isDeviceTypeface) return "";
    const stack = resolveDeviceTypefaceStack(typeface);
    return extensionContext
      ? `#nthemeclipper{--fontFamily-sans-0:${stack};font-family:${stack}}`
      : `:root{--fontFamily-sans-0:${stack}}`;
  });
  /** Applies the typeface of the shown theme, refreshing the fonts when it changes. */
  function syncTypeface() {
    const preferenceAppearance =
      userPreferences.get()?.appearance ?? userPreferences.seed.appearance;
    const next =
      resolveModeTypeface(preferenceAppearance, get(appearance).theme) ??
      defaultTypeface;
    if (next === typeface) return false;
    typeface = next;
    return true;
  }
  let accessibilitySizingFactor = $state(
    $userPreferences?.accessibilitySizingFactor ?? 1
  );
  const appStyle = $derived(
    resolveModeAppStyle($appearance ?? {}, $appearance?.theme)
  );
  const appStyleTokens = $derived(
    resolveAppStyleTokens(appStyle, $view.isPortrait)
  );

  onMount(() => {
    refreshTailwind();
    refreshSizing();
    const userPreferencesSub = userPreferences.subscribe((x) => {
      if (!userPreferences.isInitialized) return;
      const preferenceAppearance =
        x.appearance ?? userPreferences.seed.appearance;
      if (syncTypeface()) refreshTailwind();
      if (x.accessibilitySizingFactor !== accessibilitySizingFactor) {
        accessibilitySizingFactor = x.accessibilitySizingFactor ?? 1;
        refreshSizing();
      }
      if (
        $appearance.lightColorSchemeId !==
          preferenceAppearance.lightColorSchemeId ||
        $appearance.darkColorSchemeId !==
          preferenceAppearance.darkColorSchemeId ||
        $appearance.userThemeSetting !==
          preferenceAppearance.userThemeSetting ||
        $appearance.isSyncWithSystem !==
          preferenceAppearance.isSyncWithSystem ||
        resolveAppStyle($appearance.appStyle) !==
          resolveAppStyle(preferenceAppearance.appStyle) ||
        resolveFrameTone($appearance.frameTone) !==
          resolveFrameTone(preferenceAppearance.frameTone) ||
        resolveDarkAppStyle($appearance.darkAppStyle) !==
          resolveDarkAppStyle(preferenceAppearance.darkAppStyle)
      ) {
        appearance.syncAppearanceFromCloud(preferenceAppearance);
      }
    });
    const appearanceSub = appearance.subscribe(() => {
      if (userPreferences.isInitialized) syncTypeface();
      refreshTailwind();
    });
    const darkModeMediaQuery = window.matchMedia(
      "(prefers-color-scheme: dark)"
    );
    appearance.setSystemTheme(darkModeMediaQuery.matches);
    const onDarkModeChange = (e: MediaQueryListEvent) => {
      appearance.setSystemTheme(e.matches);
    };
    darkModeMediaQuery.addEventListener("change", onDarkModeChange);
    return () => {
      appearanceSub();
      userPreferencesSub();
      darkModeMediaQuery.removeEventListener("change", onDarkModeChange);
    };
  });

  /**
   *
   *
   * _Notes on extension context:_
   * `shadowRoot.host.style.fontSize` doesn't effect the font size of the extension as tailwind relies on root font size for rem units and in a shadow root extention context, rem units are not reliable as web pages may have different root font size. For now, @thedutchcoder/postcss-rem-to-px is being used as a postcss plugin to convert rem to px during build time as a workaround.
   *
   * visibility is set to visible with important to handle cases where the web pages override extension styles like on Reddit website.
   *
   *Note: Setting default root font size (16) as root size for Sheet context as regular calculation is yiedling 14.xx as root size which is resulting in smaller and hard to read text.
   TODO - test other $view.scale cases and the need for having less defaultRootFontSize for $view.scale < 0.55
   *
   */
  function refreshSizing() {
    if (isSheetContext) {
      rootFontSize = defaultRootFontSize;
    } else {
      defaultRootFontSize = resolveInterfaceRootSize(
        accessibilitySizingFactor,
        $view.scale
      );
      rootFontSize = defaultRootFontSize + 0.6 * $view.scale;
    }

    const dom = document.getElementById(extensionContext + "-root");
    if (extensionContext) {
      if (dom) {
        const shadowRoot = dom.shadowRoot;
        if (!shadowRoot) return;
        const shadowHost = shadowRoot.host as HTMLElement;
        shadowHost.style.fontSize = `${rootFontSize + 20}px`;
        shadowHost.style.setProperty("visibility", "visible", "important");
        if (isInlineExtensionContext) {
          shadowRoot
            .querySelector<HTMLElement>("#plasmo-shadow-container")
            ?.style.setProperty("z-index", "0");
        }
      } else {
        const csui = document.querySelectorAll("plasmo-csui");
        if (csui.length > 0) {
          Array.from(csui).forEach((element) => {
            const htmlElement = element as HTMLElement;
            if (!htmlElement.style.fontSize) {
              htmlElement.style.setProperty(
                "font-size",
                `${rootFontSize + 20}px`,
                "important"
              );
              htmlElement.style.setProperty(
                "visibility",
                "visible",
                "important"
              );
            }
          });
        }
      }
    } else if (!extensionContext) {
      document.documentElement.style.fontSize = `${rootFontSize}px`;
    }
  }

  /**
   *
   * Sending the colorscheme to the parent in embed context.
   *
   * Note: most of the colors are reassigned to new object instead of posting $appearance.colorScheme directly as the original json contains keys which are not accepted by the iOS app.
   */
  function refreshTailwind() {
    fontFamily = isDeviceTypeface
      ? ""
      : typeface + ", " + fallBackTypefaceString;
    if (extensionContext && ref) {
      const element = ref as unknown as HTMLElement;
      element.style.setProperty("--fontFamily-sans-0", fontFamily);
      element.style.fontFamily = fontFamily;
      return;
    }
    document.documentElement.style.setProperty(
      "--fontFamily-sans-0",
      fontFamily
    );
    if ($appearance?.colorScheme)
      postDataToParent(EmbedDataMessage.COLORS, {
        id: $appearance?.colorScheme?.id,
        label: $appearance?.colorScheme?.label,
        isDark: $appearance?.colorScheme?.isDark ?? false,
        theme: $appearance?.colorScheme?.theme ?? "",
        colors: {
          bgs1: $appearance?.colorScheme?.colors.bgs1 ?? "",
          bgs2: $appearance?.colorScheme?.colors.bgs2 ?? "",
          bgs3: $appearance?.colorScheme?.colors.bgs3 ?? "",
          bgs4: $appearance?.colorScheme?.colors.bgs4 ?? "",
          fgs1: $appearance?.colorScheme?.colors.fgs1 ?? "",
          fgs2: $appearance?.colorScheme?.colors.fgs2 ?? "",
          fgs3: $appearance?.colorScheme?.colors.fgs3 ?? "",
          fgs4: $appearance?.colorScheme?.colors.fgs4 ?? "",
          aps1: $appearance?.colorScheme?.colors.aps1 ?? "",
          aps2: $appearance?.colorScheme?.colors.aps2 ?? "",
          aps3: $appearance?.colorScheme?.colors.aps3 ?? "",
          ass1: $appearance?.colorScheme?.colors.ass1 ?? "",
          ass2: $appearance?.colorScheme?.colors.ass2 ?? "",
          ass3: $appearance?.colorScheme?.colors.ass3 ?? "",
          brs1: $appearance?.colorScheme?.colors.brs1 ?? "",
          brs2: $appearance?.colorScheme?.colors.brs2 ?? "",
          brs3: $appearance?.colorScheme?.colors.brs3 ?? ""
        }
      });
  }

  const fontsWithoutTabularSupport = [
    "Albert Sans",
    "Arvo",
    "Comic Neue",
    "Didact Gothic",
    "DM Sans",
    "Lexend",
    "Maven Pro",
    "Oxygen",
    "Parkinsans",
    "Poppins",
    "Quicksand"
  ];
  const fontsToEnlargeNumbersForGrid = ["Sen"];
  const fontsWithNoisyGridNumbers = ["Albert Sans","DM Sans","Space Grotesk", "Twenty One Native"];

  function resolveNumberTypeface(typeface: string) {
    if (fontsWithoutTabularSupport.includes(typeface))
      return "Twenty One Native, Sen, Hanken Grotesk, system-ui, sans-serif";
    else return typeface;
  }

  function resolveNumberGridSize(typeface: string) {
    if (
      fontsToEnlargeNumbersForGrid.includes(typeface) ||
      fontsWithNoisyGridNumbers.includes(typeface)
    )
      return "0.9rem";
    else return "0.85rem";
  }

  function resolveNumberGridTypeface(typeface: string) {
    if (fontsWithNoisyGridNumbers.includes(typeface))
      return "Sen, Hanken Grotesk, system-ui, sans-serif";
    else return typeface;
  }
</script>

<svelte:head>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link
    rel="preconnect"
    href="https://fonts.gstatic.com"
    crossorigin="anonymous"
  />
  <link href={generateGoogleFontsUrl()} rel="stylesheet" />
</svelte:head>

<!--Note: The font weight and tracking corrections are applied for each typeface. Space Grotesk is falling back to next available typeface if font-normal (or 400) is used. For some reason, 401 and beyond is working fine. -->
<div
  bind:this={ref}
  id={extensionContext ? "nthemeclipper" : "ntheme"}
  class={cn("flex h-full w-full", {
    "tracking-[0.01em]": typeface === "Hanken Grotesk",
    "font-[350]": typeface === "Sora",
    "font-[401]": typeface === "Space Grotesk",
    "font-[500]": typeface === "Quicksand",
    glassy: $userPreferences?.appearance?.skin == AppSkin.Glassy,
    dark: $appearance?.colorScheme?.isDark
  })}
  data-app-style={appStyle}
  data-device-typeface={isDeviceTypeface ? "" : undefined}
  data-extension-context={extensionContext}
  data-frame-palette={resolveFramePaletteAttribute($appearance?.colorScheme, {
    frameTone: $appearance?.frameTone,
    schemes: colorSchemes
  })}
  style:--app-control-radius={appStyleTokens["--app-control-radius"]}
  style:--app-panel-radius={appStyleTokens["--app-panel-radius"]}
  style:--app-tab-radius={appStyleTokens["--app-tab-radius"]}
  style:--app-shell-gap={appStyleTokens["--app-shell-gap"]}
  style:--featured-print-typeface={defaultTypeface}
  style:--number-typeface={isDeviceTypeface
    ? "var(--fontFamily-sans-0)"
    : resolveNumberTypeface(typeface)}
  style:--number-grid-size={resolveNumberGridSize(typeface)}
  style:--number-grid-typeface={isDeviceTypeface
    ? "var(--fontFamily-sans-0)"
    : resolveNumberGridTypeface(typeface)}
>
  <svelte:element this={"style"} class="ph-no-capture">
    {deviceTypefaceRule}
  </svelte:element>
  <ColorLayer>
    {@render children?.()}
  </ColorLayer>
  <GlassSkin />
</div>

<style>
  @media print {
    [data-device-typeface] {
      --fontFamily-sans-0: var(--featured-print-typeface), system-ui, sans-serif !important;
      font-family: var(--fontFamily-sans-0) !important;
    }

    [data-app-style] :global([data-device-typeface-preview]) {
      font-family: var(--featured-print-typeface), system-ui, sans-serif !important;
    }
  }

  :global([data-frame-palette]) {
    --colors-frame-ground: var(--colors-fbgs2);
  }

  :global([data-frame-palette] .app-chrome) {
    --colors-bgs1: var(--colors-fbgs1);
    --colors-bgs2: var(--colors-fbgs2);
    --colors-bgs3: var(--colors-fbgs3);
    --colors-bgs4: var(--colors-fbgs4);
    --colors-bgs5: var(--colors-fbgs5);
    --colors-fgs1: var(--colors-ffgs1);
    --colors-fgs2: var(--colors-ffgs2);
    --colors-fgs3: var(--colors-ffgs3);
    --colors-fgs4: var(--colors-ffgs4);
    --colors-brs1: var(--colors-fbrs1);
    --colors-brs2: var(--colors-fbrs2);
    --colors-brs3: var(--colors-fbrs3);
    --colors-brs4: var(--colors-fbrs4);
    --colors-aps1: var(--colors-faps1);
    --colors-aps2: var(--colors-faps2);
    --colors-aps3: var(--colors-faps3);
    --colors-onaps3: var(--colors-fonaps3);
    --colors-chrome-line: var(--colors-cbrs3);
    --colors-frame-line: var(--colors-fbrs4);
    --colors-chrome-cell-line: var(--colors-fbrs3);
    color: rgb(var(--colors-fgs1) / 1);
  }

  :global(
    [data-frame-palette] .app-chrome .fill-logo-dark:not(.app-content *)
  ) {
    fill: #ffffff;
  }

  :global(
    [data-frame-palette] .app-chrome .stroke-logo-dark:not(.app-content *)
  ) {
    stroke: #ffffff;
  }

  :global([data-frame-palette] .app-chrome .app-content) {
    --colors-bgs1: var(--colors-cbgs1);
    --colors-bgs2: var(--colors-cbgs2);
    --colors-bgs3: var(--colors-cbgs3);
    --colors-bgs4: var(--colors-cbgs4);
    --colors-bgs5: var(--colors-cbgs5);
    --colors-fgs1: var(--colors-cfgs1);
    --colors-fgs2: var(--colors-cfgs2);
    --colors-fgs3: var(--colors-cfgs3);
    --colors-fgs4: var(--colors-cfgs4);
    --colors-brs1: var(--colors-cbrs1);
    --colors-brs2: var(--colors-cbrs2);
    --colors-brs3: var(--colors-cbrs3);
    --colors-brs4: var(--colors-cbrs4);
    --colors-aps1: var(--colors-caps1);
    --colors-aps2: var(--colors-caps2);
    --colors-aps3: var(--colors-caps3);
    --colors-onaps3: initial;
    --colors-chrome-cell-line: var(--colors-cbrs3);
    color: rgb(var(--colors-fgs1) / 1);
  }

  /* TODO  - clipper case - the need for below typeface settings  */

  #nthemeclipper:where([data-extension-context="focusplayer"], :not([data-device-typeface])) {
    font-family:
      SenVariable,
      Sen,
      Space Grotesk,
      Sora,
      Hanken Grotesk,
      system-ui,
      -apple-system,
      sans-serif !important;
  }
  /* .glass {
    background-image: url(back.png);
  } */

  :root {
    --number-fallback-typeface:
      Twenty One Native, Sen, Hanken Grotesk, system-ui, sans-serif;
    --number-grid-fallback-typeface: Sen, Hanken Grotesk, system-ui, sans-serif;
  }

  /**
  * Adds support for typefaces that doesn't have tabular support for numbers
  */
  :global(.tabular-nums) {
    font-variant-numeric: tabular-nums;
    font-family: var(--number-typeface, var(--number-fallback-typeface));
  }

  /**
  * Adds support for typefaces that has noise when the numbers are arranged in a grid like in Calendar view or date picker.
  */
  :global(.number-grid-size) {
    font-size: var(--number-grid-size, 1) !important;
    font-family: var(
      --number-grid-typeface,
      var(--number-grid-fallback-typeface)
    );
  }

  .glassylavendar {
    background: linear-gradient(
      to left bottom,
      rgb(165, 180, 252),
      rgb(192, 132, 252)
    );
  }
  .glassytest {
    background: linear-gradient(
      to left bottom,
      rgb(17, 24, 39),
      rgb(75, 85, 99)
    );
  }
  .glassysoftmetal {
    background: conic-gradient(
      at left bottom,
      rgb(199, 210, 254),
      rgb(71, 85, 105),
      rgb(199, 210, 254)
    );
  }
  .glassyice {
    background: linear-gradient(
      to left bottom,
      rgb(255, 228, 230),
      rgb(204, 251, 241)
    );
  }
  .glassypowerpuff {
    background: linear-gradient(
      to left bottom,
      rgb(56, 189, 248),
      rgb(251, 113, 133),
      rgb(163, 230, 53)
    );
  }
  .glassymidnight {
    background: linear-gradient(
      to left bottom,
      rgb(29, 78, 216),
      rgb(30, 64, 175),
      rgb(17, 24, 39)
    );
  }
  .glassysunset {
    background: linear-gradient(
      to right top,
      rgb(199, 210, 254),
      rgb(254, 202, 202),
      rgb(254, 249, 195)
    );
  }
  .glassygunmetal {
    background: linear-gradient(
      to left bottom,
      rgb(229, 231, 235),
      rgb(156, 163, 175),
      rgb(75, 85, 99)
    );
  }
  .glassygotham {
    background: linear-gradient(
      to right top,
      rgb(55, 65, 81),
      rgb(17, 24, 39),
      rgb(0, 0, 0)
    );
  }
  .glassy5 {
    /* Created with https://www.css-gradient.com */
    background: #1c684e;
    background: -webkit-linear-gradient(top left, #1c684e, #76c574);
    background: -moz-linear-gradient(top left, #1c684e, #76c574);
    background: linear-gradient(to bottom right, #1c684e, #76c574);
  }
  .glassyblue {
    /* https://www.css-gradient.com/?c1=4facaf&c2=3c3263&gt=l&gd=dtr */
    background: #4facaf;
    background: -webkit-linear-gradient(top right, #4facaf, #3c3263);
    background: -moz-linear-gradient(top right, #4facaf, #3c3263);
    background: linear-gradient(to bottom left, #4facaf, #3c3263);
  }

  .glassyrainbow {
    /* Created with https://www.css-gradient.com */
    background: #3c98a8;
    background: -webkit-linear-gradient(bottom left, #3c98a8, #d700ae);
    background: -moz-linear-gradient(bottom left, #3c98a8, #d700ae);
    background: linear-gradient(to top right, #3c98a8, #d700ae);
  }
  .glassy4old {
    /* https://www.css-gradient.com/?c1=8a8397&c2=11858a&gt=l&gd=dbl */
    background: #8a8397;
    background: -webkit-linear-gradient(bottom left, #8a8397, #11858a);
    background: -moz-linear-gradient(bottom left, #8a8397, #11858a);
    background: linear-gradient(to top right, #8a8397, #11858a);
  }
  .glassy4 {
    /* https://www.css-gradient.com/?c1=8a8397&c2=11858a&gt=l&gd=dbl */
    background: #11858a;
    background: -webkit-linear-gradient(bottom left, #11858a, #8a8397);
    background: -moz-linear-gradient(bottom left, #11858a, #8a8397);
    background: linear-gradient(to top right, #11858a, #8a8397);
  }
  .glassygreeny {
    /* https://www.css-gradient.com/?c1=246773&c2=969e53&gt=l&gd=dbl */
    background: #246773;
    background: -webkit-linear-gradient(bottom left, #246773, #969e53);
    background: -moz-linear-gradient(bottom left, #246773, #969e53);
    background: linear-gradient(to top right, #246773, #969e53);
  }
  .glassygreenlight {
    /* light */
    /* https://www.css-gradient.com/?c1=c8cbe6&c2=8afdbc&gt=l&gd=dbl */
    /* Created with https://www.css-gradient.com */
    background: #c8cbe6;
    background: -webkit-linear-gradient(bottom left, #c8cbe6, #8afdbc);
    background: -moz-linear-gradient(bottom left, #c8cbe6, #8afdbc);
    background: linear-gradient(to top right, #c8cbe6, #8afdbc);
  }
  .glassy7 {
    /* https://www.css-gradient.com/?c1=f63251&c2=eaac89&gt=l&gd=dbl */
    /* Created with https://www.css-gradient.com */
    background: #f63251;
    background: -webkit-linear-gradient(bottom left, #f63251, #eaac89);
    background: -moz-linear-gradient(bottom left, #f63251, #eaac89);
    background: linear-gradient(to top right, #f63251, #eaac89);
  }
</style>
