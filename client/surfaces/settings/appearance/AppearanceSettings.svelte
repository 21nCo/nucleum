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
  import InlineInfoBanner from "@21n/ui/elements/text/InlineInfoBanner.svelte";
  import ScrollView from "@21n/ui/compositions/scrollView/ScrollView.svelte";
  import OptionSelector from "@21n/ui/elements/select/OptionSelector.svelte";
  import { Orientation } from "@21n/ui/elements/direction.enum";
  import view from "@21n/ui/environment/view.store";
  import TypefaceSelector from "@nucleum/surfaces/settings/appearance/TypefaceSelector.svelte";
  import AppStyleSelector from "@nucleum/surfaces/settings/appearance/AppStyleSelector.svelte";
  import { resolveAppStyle } from "@21n/theme/app-style";
  import { FrameTone, resolveFrameTone } from "@21n/theme/frame-tone";
  import { resolveDarkFrameSource } from "@21n/theme/frame-palette.js";
  import InterfaceSettings from "@nucleum/surfaces/settings/appearance/InterfaceSettings.svelte";
  import context from "@nucleum/client/runtime/context.store";
  import { Embed } from "@nucleum/client/runtime/context.type";
  import AppearanceProfiles from "@nucleum/surfaces/settings/appearance/AppearanceProfiles.svelte";
  import {
    findColorSchemeFamily,
    findColorSchemeFamilyByPair,
    resolveColorSchemeFamilies
  } from "@21n/theme/colorscheme-catalog";
  import type { ColorScheme } from "@21n/theme/appearance.type";
  import ColorSchemeFamilyPicker from "@nucleum/surfaces/settings/appearance/ColorSchemeFamilyPicker.svelte";
  import BoxSwitcher from "@21n/ui/elements/switcher/BoxSwitcher.svelte";
  import {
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
  let isMixedSchemes = $state(
    !findColorSchemeFamilyByPair(
      schemeFamilies,
      get(appearance).lightColorSchemeId,
      get(appearance).darkColorSchemeId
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
  /** Which mode's settings are being edited; opens on the one shown. */
  let editingMode = $state<Theme>(
    get(appearance).theme === Theme.DARK ? Theme.DARK : Theme.LIGHT
  );
  const darkTypeface = $derived(
    resolveDarkTypeface($userPreferences.appearance.darkTypeface)
  );
  const darkAppStyle = $derived(resolveDarkAppStyle($appearance.darkAppStyle));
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
    <OptionSelector
      labelProps={{ label: "Theme", orientation: Orientation.Vertical }}
      options={[
        { label: "Light", value: Theme.LIGHT },
        { label: "Dark", value: Theme.DARK }
      ]}
      size={Size.sm}
      selected={$appearance.userThemeSetting}
      onSelect={(event) => {
        switchTheme(event.detail);
      }}
    />
  {:else if $userPreferences?.appearance?.skin === AppSkin.Glassy}
    <div class="text-b3 text-fgs2">{`[ Experimental theme ]`}</div>
  {/if}
  <div class="flex flex-col gap-6 w-full" data-testid="appearance-mode-section">
    <BoxSwitcher
      isTablist={true}
      size={Size.sm}
      options={[
        { label: "Light mode", value: Theme.LIGHT, icon: "sun" },
        { label: "Dark mode", value: Theme.DARK, icon: "moon" }
      ]}
      selected={editingMode}
      onSelect={(event) => (editingMode = event.detail)}
    />
    {#if editingMode === Theme.LIGHT}
      <div class="flex flex-col gap-4 w-full" data-testid="color-scheme-section">
        <ColorSchemeFamilyPicker
          label="Colour scheme"
          variant="light"
          testId="color-scheme-light-picker"
          families={schemeFamilies}
          selected={findColorSchemeFamily(
            schemeFamilies,
            $appearance.lightColorSchemeId
          )}
          onSelect={(family) =>
            appearance.setColorSchemePair(
              family.lightId,
              isMixedSchemes ? undefined : family.darkId
            )}
        />
        {#if lightSchemeHasDarkFrame}
          <div data-testid="toggle-dark-frame">
            <SwitchInput
              checked={resolveFrameTone($appearance.frameTone) ===
                FrameTone.Dark}
              isExpanded={true}
              label={{
                label: "Dark side and top bars",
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
      <div class="flex flex-col gap-4 w-full" data-testid="color-scheme-section">
        <div data-testid="toggle-mixed-color-schemes">
          <SwitchInput
            checked={!isMixedSchemes}
            isExpanded={true}
            label={{
              label: "Same colour scheme as light mode",
              tooltip: {
                body: "Use the dark variant of the light mode colour scheme."
              }
            }}
            onChange={(event) => {
              isMixedSchemes = !event.detail;
              if (event.detail && !currentFamily) {
                const family = findColorSchemeFamily(
                  schemeFamilies,
                  $appearance.lightColorSchemeId
                );
                if (family)
                  appearance.setColorSchemePair(family.lightId, family.darkId);
              }
            }}
          />
        </div>
        {#if isMixedSchemes}
          <ColorSchemeFamilyPicker
            label="Colour scheme"
            variant="dark"
            testId="color-scheme-dark-picker"
            families={schemeFamilies}
            selected={findColorSchemeFamily(
              schemeFamilies,
              $appearance.darkColorSchemeId
            )}
            onSelect={(family) =>
              appearance.setColorSchemePair(undefined, family.darkId)}
          />
        {/if}
      </div>
      <div class="flex flex-col gap-4 w-full" data-testid="dark-typeface-section">
        <SwitchInput
          checked={darkTypeface === null}
          isExpanded={true}
          label={{ label: "Same font as light mode" }}
          onChange={(event) =>
            userPreferences.setAppearance({
              darkTypeface: event.detail
                ? null
                : ($userPreferences.appearance.typeface ?? "Sen")
            })}
        />
        {#if darkTypeface !== null}
          <TypefaceSelector
            label={{ label: "Font", orientation: Orientation.Vertical }}
            value={darkTypeface}
            onSelect={(event) =>
              userPreferences.setAppearance({ darkTypeface: event.detail })}
            size={Size.sm}
            {parentBackgroundIndex}
          />
        {/if}
      </div>
      <div class="flex flex-col gap-4 w-full" data-testid="dark-app-style-section">
        <SwitchInput
          checked={darkAppStyle === null}
          isExpanded={true}
          label={{ label: "Same app style as light mode" }}
          onChange={(event) =>
            appearance.setDarkAppStyle(
              event.detail ? null : resolveAppStyle($appearance.appStyle)
            )}
        />
        {#if darkAppStyle !== null}
          <AppStyleSelector
            selected={darkAppStyle}
            onSelect={(style) => appearance.setDarkAppStyle(style)}
            size={Size.sm}
          />
        {/if}
      </div>
    {/if}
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

  {#if $appearance.isSyncWithSystem}
    <InlineInfoBanner
      content="Dark and light themes will be switched automatically according to the system setting on your device."
      size={Size.sm}
    />
  {/if}

  {#if !$view.isConstrainedWidth}
    <SwitchInput
      checked={$userPreferences.appearance.isBlurredBgForPopups}
      onChange={(event) => {
        userPreferences.setAppearance({
          isBlurredBgForPopups: event.detail
        });
      }}
      isExpanded={true}
      label={{
        label: "Blurred background for popups",
        tooltip: {
          body: "Enable this to blur the background of popups."
        }
      }}
    />
  {/if}
  {#if $context.embed !== Embed.HANDSET}
    <InterfaceSettings />
  {/if}
</ScrollView>
