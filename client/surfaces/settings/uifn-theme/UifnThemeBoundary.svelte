<svelte:options runes={true} />

<script lang="ts">
  import type { Snippet } from "svelte";
  import { mountTheme } from "@uifn/theme";
  import appearanceStore, {
    fallBackTypefaceString
  } from "@nucleum/shared-state/appearance/appearance.store";
  import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
  import {
    createNucleumUifnTheme,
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

  let boundaryElement = $state<HTMLDivElement | null>(null);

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

  const theme = $derived(createNucleumUifnTheme(resolvedInput));

  $effect(() => {
    const root = boundaryElement;
    if (!root) return;
    const mounted = mountTheme(theme, { root });
    return () => {
      mounted.unmount();
    };
  });
</script>

<div
  bind:this={boundaryElement}
  class={className || undefined}
  data-testid={testId}
  data-uifn-theme-boundary="true"
>
  {@render children?.()}
</div>
