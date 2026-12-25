<script lang="ts">
  import { type IActiveNodeStore } from "@nucleum/features/memory/node/node.store";
  import MediaContent from "@nucleum/features/memory/node/content/MediaContent.svelte";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import { NodeView } from "@nucleum/features/memory/node/node.type";
  import FullScreenCloseButton from "@nucleum/shell/navigation/components/FullScreenCloseButton.svelte";
  import NodeBirdView from "@nucleum/features/memory/node/birdView/NodeBirdView.svelte";
  import MediaNodeCwTitlePanel from "../MediaNodeCwTitlePanel.svelte";
  import { page } from "$app/stores";
  import { isFullScreenPage } from "@nucleum/shell/navigation/navigation";
  import {
    contextZone,
    isResourceInContextZone
  } from "@nucleum/shell/topNav/contextZone/context-zone";
  import { isInPlaceResource } from "@nucleum/shared-state/resources/in-place-resource";
  import { rightPanelCollapsed } from "@nucleum/features/records/right-panel-collapse";
  import { isMediaTitlePanelShown } from "@nucleum/features/memory/node/node-layout";
  import { isTitleReadOnly } from "@nucleum/features/records/title-rename";
  import { cn } from "@21n/ui/environment/presentation";
  import view from "@21n/ui/environment/view.store";
  let {
    node,
    accessMode = undefined,
    nodeView = NodeView.CONTENT,
    isConstrainedWidth = false
  }: {
    node: IActiveNodeStore;
    /** Mode this view of the node is open in; views share one store. */
    accessMode?: AccessMode;
    nodeView?: NodeView;
    isConstrainedWidth?: boolean;
  } = $props();
  const isContextZoneHosted = contextZone.isHosted;
  /** Shown inside another page, such as an item opened in a space. */
  const isInPlaceView = isInPlaceResource();
  const isTitlePanelShown = $derived(
    isMediaTitlePanelShown({
      isConstrainedWidth,
      isInEditMode: !!$node?.isInEditMode,
      isReadOnly: isTitleReadOnly($node),
      isTitleInTopBar: isResourceInContextZone(
        $isContextZoneHosted,
        $view,
        accessMode,
        isInPlaceView
      ),
      isRightPanelShown:
        nodeView !== NodeView.BIRD &&
        !$rightPanelCollapsed &&
        !isFullScreenPage($node?.id, $page.url.searchParams),
      panel: $node?.panel
    })
  );
</script>

{#if $node}
  <div
    class={cn("relative flex w-full h-full", {
      "flex-col cw:flex-col-reverse": isConstrainedWidth || !isTitlePanelShown,
      "flex-col-reverse": !isConstrainedWidth && isTitlePanelShown
    })}
  >
    {#if nodeView === NodeView.BIRD}
      <NodeBirdView {node} />
    {:else}
      <MediaContent {node} {accessMode} {isConstrainedWidth} />
    {/if}
    {#if isTitlePanelShown}
      <MediaNodeCwTitlePanel
        {node}
        {accessMode}
        isTopRightCovered={!isConstrainedWidth && $rightPanelCollapsed}
      />
    {/if}
    {#if (accessMode === AccessMode.BESIDE_BASE || accessMode === AccessMode.BESIDE_PAGE) && !$node.panel}
      <FullScreenCloseButton {accessMode} isFloat={true} />
    {/if}
  </div>
{/if}
