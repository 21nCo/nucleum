<svelte:options runes={true} />

<script lang="ts">
  import type { Snippet } from "svelte";
  import appearanceStore, {
    fallBackTypefaceString
  } from "@nucleum/shared-state/appearance/appearance.store";
  import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
  import {
    formatUifnTokensStyle,
    mapNucleumAppearanceToUifnTokens,
    resolveUifnThemeMode,
    type NucleumAppearanceInput
  } from "./uifn-theme";

  let {
    children,
    appearance: appearanceOverride = undefined,
    class: className = "",
    testId = "uifn-theme-boundary"
  }: {
    children?: Snippet;
    appearance?: NucleumAppearanceInput | null;
    class?: string;
    testId?: string;
  } = $props();

  const resolvedInput = $derived<NucleumAppearanceInput | null>(
    appearanceOverride !== undefined
      ? appearanceOverride
      : {
          theme: $appearanceStore?.theme,
          colorScheme: $appearanceStore?.colorScheme,
          appStyle: $appearanceStore?.appStyle,
          darkAppStyle: $appearanceStore?.darkAppStyle,
          typeface: $userPreferences?.appearance?.typeface,
          darkTypeface: $userPreferences?.appearance?.darkTypeface,
          fallbackTypeface: fallBackTypefaceString
        }
  );

  const mode = $derived(resolveUifnThemeMode(resolvedInput));
  const tokens = $derived(mapNucleumAppearanceToUifnTokens(resolvedInput));
  const inlineStyle = $derived(formatUifnTokensStyle(tokens));
</script>

<div
  class={className || undefined}
  data-testid={testId}
  data-uifn-theme-boundary="true"
  data-uifn-theme={mode}
  style={inlineStyle}
>
  {@render children?.()}
</div>
