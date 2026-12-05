<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import SettingsAsPageLayout from "@nucleum/surfaces/settings/asPage/SettingsAsPageLayout.svelte";
  import { requireActionRenderer } from "@nucleum/shared-state/resources/action-renderer";
  import { page } from "$app/stores";
  import view from "@21n/ui/environment/view.store";
  import SettingsAsModal from "@nucleum/surfaces/settings/SettingsAsModal.svelte";
  import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";

  import ComponentEmbedLayer from "@nucleum/shell/layers/ComponentEmbedLayer.svelte";
  import { isPortraitMiniPlayerDocked } from "@nucleum/shell/overlays/portrait-dock";
  let {
    isModal = false
  }: {
    /** Set by the modal layer when Settings is hosted in a modal. */
    isModal?: boolean;
  } = $props();
  const ComponentResolver = requireActionRenderer();
  const route = $derived($page.url.searchParams.get(AppSearchParam.SETTING));
  const backPath = $derived(
    $page.url.searchParams.get(AppSearchParam.RETURN_TO)
  );
  const backClearance = $derived(
    $view.isPortrait && ($view.isConstrainedWidth || !isModal)
      ? ($isPortraitMiniPlayerDocked ? "11rem" : "6rem")
      : undefined
  );
  const isShortDocked = $derived(
    $isPortraitMiniPlayerDocked && $view.height <= 320
  );

  function handleBack() {
    if (backPath) navigation.gotoPath(backPath);
  }
</script>

{#if $view.isConstrainedWidth}
  <SettingsAsPageLayout
    isShowBackButton={backPath !== null}
    {backClearance}
    {isShortDocked}
    onBack={handleBack}
  >
    {#if route}
      <ComponentResolver path={route} />
    {:else}
      <EmptyStatusView
        subText="Please select an option from the left panel to get started"
      />
    {/if}
  </SettingsAsPageLayout>
{:else}
  <SettingsAsModal {isModal} {backClearance} />
{/if}
<ComponentEmbedLayer isBackNavigable={true} />
