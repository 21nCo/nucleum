<script lang="ts">
  import TableOfContents from "@nucleum/features/memory/markdown/TableOfContents.svelte";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import { properCase } from "@21n/shared-utils/text.utils";
  import NodeHistoryPane from "@nucleum/features/memory/common/history/NodeHistoryPane.svelte";
  import NodeLinksPane from "@nucleum/features/memory/node/links/NodeLinksPane.svelte";
  import type { IActiveNodeStore } from "@nucleum/features/memory/node/node.store";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import NodeTracesPane from "@nucleum/features/memory/node/traces/NodeTracesPane.svelte";
  import NodeSidenotesPane from "@nucleum/features/memory/node/rightPanel/NodeSidenotesPane.svelte";
  import PropertiesPane from "@nucleum/features/collections/properties/PropertiesPane.svelte";
  import NodeMetadataPane from "@nucleum/features/memory/node/metadata/NodeMetadataPane.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import { useRightPanelDesign } from "@nucleum/features/records/right-panel-design.svelte";
  let {
    node,
    mdId = undefined,
    renderingDetails = undefined,
    isHeadingShown = true
  }: {
    node: IActiveNodeStore;
    mdId?: string | undefined;
    renderingDetails?: any;
    /**
     * Shows the panel's name and close button; left out when the right
     * panel's view switcher names the view and closes it.
     */
    isHeadingShown?: boolean;
  } = $props();

  /** The right panel design this view follows, inside a right panel. */
  const design = useRightPanelDesign();
</script>

<div
  class={cn("flex flex-col h-full w-full overflow-y-auto items-start", {
    "gap-3 cw:py-4 cw:px-0 p-4": $design === "current",
    "gap-3 px-5 pt-3 pb-4": $design === "canvas",
    "px-3 pt-1 pb-3": $design === "cards",
    "gap-4 px-6 pt-3 pb-4": $design === "sheet"
  })}
  data-right-panel-view={$node.panel}
>
  <div
    class={cn("flex flex-col w-full items-start", {
      contents: $design === "current",
      "flex-1 min-h-0 gap-3": $design === "canvas" || $design === "sheet",
      "flex-1 min-h-0 gap-3 p-3 border border-brs2 bg-bgs1 shadow-sm overflow-y-auto":
        $design === "cards",
      "rounded-2xl": $design === "cards" && $shape.isRounded,
      "rounded-lg": $design === "cards" && !$shape.isRounded
    })}
  >
  {#if isHeadingShown}
    <div class="w-full flex items-center justify-between gap-2">
      <Text
        content={$node.panel === ResourcePanelType.SIDENOTES
          ? "Side note"
          : properCase($node.panel)}
        style={TextStyle.PANEL_HEADING_SMALL}
      />
      <Button
        icon="x-circle"
        tooltip="Close"
        onclick={() => {
          node.switchPanel($node.defaultPanel);
        }}
      />
    </div>
  {/if}
  {#if $node.panel === ResourcePanelType.OUTLINE && mdId}
    <TableOfContents {mdId} />
  {:else if $node.panel === ResourcePanelType.LINKS}
    <NodeLinksPane {node} />
  {:else if $node.panel === ResourcePanelType.PROPERTIES}
    <PropertiesPane item={node} resource={Resource.node} />
  {:else if $node.panel === ResourcePanelType.BOOKMARKS}
    <NodeTracesPane {node} />
  {:else if $node.panel === ResourcePanelType.ACTIVITY}
    <NodeHistoryPane {node} />
  {:else if $node.panel === ResourcePanelType.SIDENOTES}
    <NodeSidenotesPane {node} />
  {:else if $node.panel === ResourcePanelType.METADATA}
    <NodeMetadataPane {node} {renderingDetails} />
  {/if}
  </div>
</div>
