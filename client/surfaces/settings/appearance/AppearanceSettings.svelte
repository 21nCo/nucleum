<script lang="ts">
  import {
    appConstants,
    appStore
  } from "@nucleum/shared-state/app-context/app.store";
  import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
  import { onMount } from "svelte";
  import { AppSkin, Theme } from "@21n/theme/appearance.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import appearance from "@nucleum/shared-state/appearance/appearance.store";
  import { get } from "svelte/store";
  import SwitchInput from "@21n/ui/elements/toggle/SwitchInput.svelte";
  import ScrollView from "@21n/ui/compositions/scrollView/ScrollView.svelte";
  import { Orientation } from "@21n/ui/elements/direction.enum";
  import TypefaceSelector from "@nucleum/surfaces/settings/appearance/TypefaceSelector.svelte";
  import AppStyleSelector from "@nucleum/surfaces/settings/appearance/AppStyleSelector.svelte";
  import { resolveAppStyle } from "@21n/theme/app-style";
  import { FrameTone, resolveFrameTone } from "@21n/theme/frame-tone";
  import { resolveDarkFrameSource } from "@21n/theme/frame-palette.js";
  import InterfaceSizeSetting from "@nucleum/surfaces/settings/appearance/InterfaceSizeSetting.svelte";
  import InterfaceSettings from "@nucleum/surfaces/settings/appearance/InterfaceSettings.svelte";
  import context from "@nucleum/client/runtime/context.store";
  import { Embed } from "@nucleum/client/runtime/context.type";
  import AppearanceProfiles from "@nucleum/surfaces/settings/appearance/AppearanceProfiles.svelte";
  import {
    findColorSchemeFamily,
    findColorSchemeFamilyByPair,
    findColorSchemeFamilyForMixedPair,
    resolveColorSchemeFamilies
  } from "@21n/theme/colorscheme-catalog";
  import type { ColorScheme } from "@21n/theme/appearance.type";
  import ColorSchemeFamilyPicker from "@nucleum/surfaces/settings/appearance/ColorSchemeFamilyPicker.svelte";
  import BoxSwitcher from "@21n/ui/elements/switcher/BoxSwitcher.svelte";
  import PanelSwitcher from "@21n/ui/elements/switcher/PanelSwitcher.svelte";
  import {
    BarStyle,
    PanelSwitcherStyle
  } from "@21n/ui/elements/switcher/switcher.enum";
  import FormControlLabelWrapper from "@21n/ui/elements/text/formLabel/FormControlLabelWrapper.svelte";
  import {
    DEFAULT_TYPEFACE,
    resolveDarkAppStyle,
    resolveDarkTypeface
  } from "@nucleum/shared-state/appearance/appearance-mode";
  let { parentBackgroundIndex = 1 }: { parentBackgroundIndex?: number } =
    $props();
  void parentBackgroundIndex;
  onMount(() => {
    if ($userPreferences.appearance.skin !== AppSkin.Clean) {
      userPreferences.setAppearance({ skin: AppSkin.Clean });
    }
  });
  const schemeFamilies = resolveColorSchemeFamilies(
    (appConstants.colorSchemes ?? []) as ColorScheme[]
  );
  const currentFamily = $derived(
    findColorSchemeFamilyByPair(
      schemeFamilies,
      $appearance.lightColorSchemeId,
      $appearance.darkColorSchemeId
    )
  );
  /**
   * Whether dark mode has its own settings: its own font or app style, or a
   * dark scheme outside the light scheme's family. Follows the saved
   * settings, so applying a profile updates it; turning the switch on saves
   * dark mode's own font and app style, which keeps it on.
   */
  const isPerMode = $derived(
    resolveDarkAppStyle($appearance.darkAppStyle) !== null ||
      resolveDarkTypeface($userPreferences.appearance?.darkTypeface) !==
        null ||
      !findColorSchemeFamilyByPair(
        schemeFamilies,
        $appearance.lightColorSchemeId,
        $appearance.darkColorSchemeId
      )
  );
  /** Studio schemes draw their own frame; others can borrow their dark variant's. */
  const lightSchemeHasDarkFrame = $derived(
    !!resolveDarkFrameSource(
      (appConstants.colorSchemes ?? []).find(
        (scheme) => scheme.id === $appearance.lightColorSchemeId
      ),
      (appConstants.colorSchemes ?? []) as ColorScheme[]
    )
  );
  function switchTheme(theme: Theme | undefined) {
    if (!theme) return;
    appearance.modifyUserThemeSetting(theme);
  }
  /** The mode on screen now. */
  const shownMode = $derived(
    $appearance.theme === Theme.DARK ? Theme.DARK : Theme.LIGHT
  );
  /** Which mode's settings are being edited; opens on the one shown. */
  let editingMode = $state<Theme>(
    get(appearance).theme === Theme.DARK ? Theme.DARK : Theme.LIGHT
  );
  $effect(() => {
    editingMode = shownMode;
  });
  const darkTypeface = $derived(
    resolveDarkTypeface($userPreferences.appearance.darkTypeface)
  );
  const darkAppStyle = $derived(resolveDarkAppStyle($appearance.darkAppStyle));

  /**
   * The light and dark schemes in use when the switch was turned on in this
   * view. Turning it off puts them back while they are still in use, so a
   * round trip leaves the schemes as they were.
   */
  let pairBeforePerMode = $state<
    { lightId?: string; darkId?: string } | undefined
  >(undefined);

  /**
   * Turning per-mode settings on starts dark mode as a copy of light mode;
   * turning them off makes dark mode follow light mode again.
   */
  function setPerMode(isOn: boolean) {
    appearance.setPendingTypeface("darkTypeface");
    if (isOn) {
      editingMode = Theme.DARK;
      pairBeforePerMode = {
        lightId: $appearance.lightColorSchemeId,
        darkId: $appearance.darkColorSchemeId
      };
      userPreferences.setAppearance({
        darkTypeface: $userPreferences.appearance.typeface ?? DEFAULT_TYPEFACE
      });
      appearance.setDarkAppStyle(resolveAppStyle($appearance.appStyle));
      return;
    }
    editingMode = Theme.LIGHT;
    userPreferences.setAppearance({ darkTypeface: null });
    appearance.setDarkAppStyle(null);
    const before = pairBeforePerMode;
    pairBeforePerMode = undefined;
    const isUnchanged =
      !!before &&
      before.lightId === $appearance.lightColorSchemeId &&
      before.darkId === $appearance.darkColorSchemeId;
    if (isUnchanged) {
      appearance.setColorSchemePair(before.lightId, before.darkId);
      return;
    }
    if (
      findColorSchemeFamilyByPair(
        schemeFamilies,
        $appearance.lightColorSchemeId,
        $appearance.darkColorSchemeId
      )
    ) {
      return;
    }
    const family = findColorSchemeFamilyForMixedPair(
      schemeFamilies,
      $appearance.lightColorSchemeId,
      $appearance.darkColorSchemeId
    );
    if (family) appearance.setColorSchemePair(family.lightId, family.darkId);
  }
</script>

<ScrollView class="flex flex-col gap-8" bottomSpacerSize={Size.sm}>
  <AppearanceProfiles />
  <SwitchInput
    checked={$appearance.isSyncWithSystem}
    onChange={(event) => {
      appearance.modifySyncWithSystem(event.detail);
    }}
    isExpanded={true}
    label={{
      label: "Sync theme with system",
      tooltip: {
        body: "Enable this to automatically switch between light and dark themes based on your system settings."
      }
    }}
  />
  {#if $userPreferences?.appearance?.skin === AppSkin.Clean && !$appearance.isSyncWithSystem}
    <FormControlLabelWrapper
      props={{ label: "Theme", orientation: Orientation.Horizontal }}
      size={Size.sm}
    >
      <BoxSwitcher
        size={Size.sm}
        trackSize={Size.sm}
        isSegmented={true}
        ariaLabel="Theme"
        options={[
          { label: "Light", value: Theme.LIGHT, icon: "sun" },
          { label: "Dark", value: Theme.DARK, icon: "moon" }
        ]}
        selected={$appearance.userThemeSetting}
        onSelect={(event) => switchTheme(event.detail)}
      />
    </FormControlLabelWrapper>
  {:else if $userPreferences?.appearance?.skin === AppSkin.Glassy}
    <div class="text-b3 text-fgs2">{`[ Experimental theme ]`}</div>
  {/if}
  <div class="flex flex-col gap-8 w-full" data-testid="appearance-mode-section">
    <div data-testid="toggle-per-mode-appearance">
      <SwitchInput
        checked={isPerMode}
        isExpanded={true}
        label={{
          label: "Different settings for dark mode",
          tooltip: {
            body: "Pick a separate colour scheme, font and app style for dark mode."
          }
        }}
        onChange={(event) => setPerMode(event.detail)}
      />
    </div>
    <div class="flex flex-col gap-6 w-full">
      {#if isPerMode}
        <div class="flex justify-center">
          <PanelSwitcher
            items={[
              { label: "Light mode", value: Theme.LIGHT },
              { label: "Dark mode", value: Theme.DARK }
            ]}
            value={editingMode}
            style={PanelSwitcherStyle.BAR}
            barStyle={BarStyle.DOT}
            onSwitch={(event) => (editingMode = event.detail)}
          />
        </div>
      {/if}
      {#if !isPerMode || editingMode === Theme.LIGHT}
        <div
          class="flex flex-col gap-4 w-full"
          data-testid="color-scheme-section"
        >
          {#if isPerMode}
            <ColorSchemeFamilyPicker
              label="Colour scheme"
              variant="light"
              testId="color-scheme-light-picker"
              families={schemeFamilies}
              selected={findColorSchemeFamily(
                schemeFamilies,
                $appearance.lightColorSchemeId,
                "light"
              )}
              onSelect={(family) =>
                appearance.setColorSchemePair(family.lightId, undefined)}
            />
          {:else}
            <ColorSchemeFamilyPicker
              label="Colour scheme"
              families={schemeFamilies}
              selected={currentFamily}
              onSelect={(family) =>
                appearance.setColorSchemePair(family.lightId, family.darkId)}
            />
          {/if}
          {#if lightSchemeHasDarkFrame}
            <div data-testid="toggle-dark-frame">
              <SwitchInput
                checked={resolveFrameTone($appearance.frameTone) ===
                  FrameTone.Dark}
                isExpanded={true}
                label={{
                  label: "Dark side and top bars in light mode",
                  tooltip: {
                    body: "Draw the side and top bars with the colours of the scheme's dark variant, keeping pages light."
                  }
                }}
                onChange={(event) =>
                  appearance.setFrameTone(
                    event.detail ? FrameTone.Dark : FrameTone.Match
                  )}
              />
            </div>
          {/if}
        </div>
        <TypefaceSelector
          label={{ label: "Font", orientation: Orientation.Vertical }}
          value={$userPreferences.appearance.typeface || "Sen"}
          onSelect={(event) =>
            userPreferences.setAppearance({ typeface: event.detail })}
          size={Size.sm}
          {parentBackgroundIndex}
        />
        <AppStyleSelector
          selected={resolveAppStyle($appearance.appStyle)}
          onSelect={(style) => appearance.setAppStyle(style)}
          size={Size.sm}
        />
      {:else}
        <div
          class="flex flex-col gap-4 w-full"
          data-testid="color-scheme-section"
        >
          <ColorSchemeFamilyPicker
            label="Colour scheme"
            variant="dark"
            testId="color-scheme-dark-picker"
            families={schemeFamilies}
            selected={findColorSchemeFamily(
              schemeFamilies,
              $appearance.darkColorSchemeId,
              "dark"
            )}
            onSelect={(family) =>
              appearance.setColorSchemePair(undefined, family.darkId)}
          />
        </div>
        <TypefaceSelector
          label={{ label: "Font", orientation: Orientation.Vertical }}
          preference="darkTypeface"
          value={darkTypeface ??
            $appearance.pendingTypefaces?.typeface?.saved?.family ??
            $userPreferences.appearance.typeface ??
            DEFAULT_TYPEFACE}
          onSelect={(event) =>
            userPreferences.setAppearance({ darkTypeface: event.detail })}
          size={Size.sm}
          {parentBackgroundIndex}
        />
        <AppStyleSelector
          selected={darkAppStyle ?? resolveAppStyle($appearance.appStyle)}
          onSelect={(style) => appearance.setDarkAppStyle(style)}
          size={Size.sm}
        />
      {/if}
    </div>
  </div>
  <!-- {#if $appStore.isDebugMode}
    <div>
      <Switcher
        label="Glassy theme trails"
        {parentBackgroundIndex}
        items={appConstants.tempColorSchemes}
        selectionStyle={SelectionItemActiveStyle.SIDEBAR}
        onSwitch={onTempSchemeChange}
        bind:selectedIndex={selectedTempSchemeIndex}
      />
    </div>
  {/if} -->

  <InterfaceSizeSetting />
  {#if $context.embed !== Embed.HANDSET}
    <InterfaceSettings />
  {/if}
</ScrollView>
