<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { resolveNavigationLinkTarget } from "@nucleum/shell/navigation/link-target";
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import type { Snippet } from "svelte";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
  import { Orientation } from "@21n/ui/elements/direction.enum";
  import SettingsList from "@nucleum/surfaces/settings/asPage/SettingsList.svelte";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import ProfileCpSection from "@nucleum/surfaces/account/profile/ProfileCPSection.svelte";
  import { page } from "$app/stores";
  import { retrieveCurrentColors } from "@21n/theme/color-presentation";
  import Panel from "@nucleum/shell/paint/Panel.svelte";
  import view from "@21n/ui/environment/view.store";
  import appearance from "@nucleum/shared-state/appearance/appearance.store";
  import NavigationHeader from "@nucleum/shell/navigation/components/NavigationHeader.svelte";
  import SettingsFooter from "@nucleum/surfaces/settings/SettingsFooter.svelte";
  import { requireProductConfig } from "@nucleum/shared-state/product/product-config-host";
  import { requireSurfaceProductConfig } from "@nucleum/shared-state/product/surface-config-host";
  import OfflineStatusIndicator from "@nucleum/surfaces/settings/sync/OfflineStatusIndicator.svelte";
  let {
    isShowBackButton = false,
    backClearance,
    onBack = undefined,
    children = undefined,
    right = undefined
  }: {
    isShowBackButton?: boolean;
    /** CSS length reserving room for the floating Back control. */
    backClearance?: string;
    /** Leaves Settings from its index; a subpage goes back to the index. */
    onBack?: () => void;
    children?: Snippet | undefined;
    right?: Snippet | undefined;
  } = $props();
  /**
   * Ends the index above the floating Back control, so no row slides under it.
   * In short windows the left gutter keeps rows beside Back and end padding
   * lets the last rows scroll above the dock.
   */
  const listInset = $derived(
    backClearance && `clamp(0px, 100vh - 12rem, ${backClearance})`
  );
  const listBackGutter = $derived(
    listInset && `clamp(0px, (${backClearance} - ${listInset}) * 4, 4rem)`
  );
  const selectedSetting = $derived(
    $page.url.searchParams.get(AppSearchParam.SETTING)
  );
  const isCpHome = $derived(selectedSetting === null);
  const selectedSettingLabel = $derived(
    (selectedSetting
      ? requireCommandHost().resolveAction(selectedSetting)
      : $appStore.currentComponent
    )?.label ?? ""
  );
  let color = retrieveCurrentColors($appearance)?.aps1;
  const cpConfiguration = requireSurfaceProductConfig().settings;
  void color;

  /** Only forward an in-app return destination to the Settings page callback. */
  function backFromIndex() {
    const path = $page.url.searchParams.get(AppSearchParam.RETURN_TO);
    if (
      path &&
      /^\/(?![/\\\t\r\n])/.test(path) &&
      resolveNavigationLinkTarget(path, $page.url.origin)?.kind === "internal"
    ) {
      onBack?.();
      return;
    }
    const product = requireProductConfig();
    const home = $view.isPortrait ? product.homePathPt : product.homePath;
    navigation.gotoPath(`/${home}`);
  }
</script>

{#if $view.isPortrait && !isCpHome}
  <div class="flex flex-col h-full w-full gap-2 px-4 py-2 otop:pt-12">
    <NavigationHeader
      label={selectedSettingLabel}
      backCallback={() => {
        navigation.toggleSearchParam([AppSearchParam.SETTING]);
      }}
    />
    <div
      data-testid="settings-subpage-scroll"
      class="flex flex-col flex-grow basis-96"
    >
      <div class="grow shrink-0" style:padding-bottom={backClearance}>
        {@render children?.()}
      </div>
    </div>
  </div>
{:else if isCpHome || !$view.isPortrait}
  <div class="flex w-full h-full bg-bgs2">
    <Panel
      title="Settings"
      {isShowBackButton}
      parentBgIndex={2}
      onBack={backFromIndex}
    >
      {#snippet nonPadded()}
        <div
          data-testid="settings-index-scroll"
          class="grow overflow-auto"
          style:margin-bottom={listInset}
          style:padding-left={listBackGutter}
        >
          <div
            class="flex flex-col gap-8 {listInset ? '' : 'pb-20'}"
            style:padding-bottom={listInset &&
              `calc(${backClearance} - ${listInset})`}
          >
            <div class="pt-4">
              <ProfileCpSection
                onclick={() =>
                  navigation.toggleSearchParam({
                    [AppSearchParam.SETTING]: "account"
                  })}
                parentBackgroundIndex={0}
              />
            </div>
            {#if cpConfiguration}
              {#each cpConfiguration as item}
                <SettingsList
                  sectionName={item.isHideTitle ? "" : item.section}
                  items={item.children}
                  orientation={item.orientation
                    ? item.orientation
                    : Orientation.Horizontal}
                />
              {/each}
            {/if}
            <SettingsFooter />
          </div>
        </div>
      {/snippet}
      {#snippet topRightActions()}
        <OfflineStatusIndicator />
      {/snippet}
      {#snippet right()}
        {#if right}
          {@render right?.()}
        {:else}
          <div class="p-4 flex flex-col gap-4 w-full h-full items-start">
            {#if !isCpHome}
              <Text
                style={TextStyle.PANEL_HEADING}
                content={selectedSettingLabel}
              />
            {/if}
            <div class="w-full flex-grow">
              {@render children?.()}
            </div>
          </div>
        {/if}
      {/snippet}
    </Panel>
  </div>
{/if}
