<script lang="ts">
  import { cn } from "@21n/ui/environment/presentation";
  import type { IActiveNodeStore } from "@nucleum/features/memory/node/node.store";
  import type { AccessMode } from "@nucleum/datafn/resource.type";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import NodeRightPaneContent from "@nucleum/features/memory/node/rightPanel/NodeRightPaneContent.svelte";
  import NodeDefaultRightPane from "./NodeDefaultRightPane.svelte";
  import { fly } from "svelte/transition";
  import { quadInOut } from "svelte/easing";
  let {
    node,
    accessMode = undefined,
    renderingDetails = undefined,
    isConstrainedWidth = false,
    isHeadingShown = true
  }: {
    node: IActiveNodeStore;
    /** Mode this view of the node is open in; views share one store. */
    accessMode?: AccessMode;
    renderingDetails?: any;
    isConstrainedWidth?: boolean;
    /** Shows a panel's name and close button above its content. */
    isHeadingShown?: boolean;
  } = $props();
  const panelsWithLargerContent = [
    ResourcePanelType.SIDENOTES,
    ResourcePanelType.LINKS,
    ResourcePanelType.ACTIVITY
  ];
  /** The overview side panel, as beside a note; other panels open in its place. */
  let isOverview = $derived(
    !$node.panel ||
      $node.panel === ResourcePanelType.OVERVIEW ||
      $node.panel === ResourcePanelType.INFO ||
      $node.panel === ResourcePanelType.CONTENT ||
      $node.panel === ResourcePanelType.DEFAULT
  );
  let isExpanded = $derived(
    !isOverview &&
      !!$node.panel &&
      panelsWithLargerContent.includes($node.panel as ResourcePanelType)
  );
</script>

<aside
  class={cn(
    "flex flex-col h-full gap-4 justify-center items-center mo:w-full cw:min-w-full transition-all duration-300",
    {
      "w-[28rem] shrink-0": isOverview && !isConstrainedWidth,
      "min-w-96 w-3/10": !isOverview && !isExpanded,
      "min-w-96 w-1/2": isExpanded,
      "w-full px-3": isConstrainedWidth
    }
  )}
  in:fly={{ x: 10, duration: 300, easing: quadInOut }}
>
  {#if !isOverview}
    <NodeRightPaneContent {node} {renderingDetails} {isHeadingShown} />
  {:else}
    <NodeDefaultRightPane {node} {accessMode} />
  {/if}
</aside>
