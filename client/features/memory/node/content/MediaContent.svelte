<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import { type IActiveNodeStore } from "@nucleum/features/memory/node/node.store";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import { cn } from "@21n/ui/environment/presentation";
  import MediaNodeRightPane from "@nucleum/features/memory/node/rightPanel/MediaNodeRightPane.svelte";
  import { setContext } from "svelte";
  import view from "@21n/ui/environment/view.store";
  import MediaContentResolver from "@nucleum/features/memory/node/content/MediaContentResolver.svelte";

  import { isRecordId } from "@nucleum/datafn/resource.utils";
  import context from "@nucleum/client/runtime/context.store";
  import { OperatingSystem } from "@nucleum/client/runtime/context.type";
  import { Context } from "@nucleum/shared-state/app-context/app-store.type";
  import { page } from "$app/stores";
  import { isFullScreenPage } from "@nucleum/shell/navigation/navigation";
  import { getPanelHeaderHost } from "@nucleum/features/records/panel-header-host.svelte";
  import RightPanelSurface from "@nucleum/features/records/RightPanelSurface.svelte";
  import { rightPanelCollapsed } from "@nucleum/features/records/right-panel-collapse";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  let {
    node,
    accessMode = undefined,
    isConstrainedWidth = false
  }: {
    node: IActiveNodeStore;
    /** Mode this view of the node is open in; views share one store. */
    accessMode?: AccessMode;
    isConstrainedWidth?: boolean;
  } = $props();
  let renderingDetails = $state<any>(undefined);
  /** Maximized (Z), the content takes the whole page and the side panel steps aside. */
  const isMaximized = $derived(isFullScreenPage($node.id, $page.url.searchParams));
  /** Another panel than the overview is open, such as Links or Activity. */
  const isOtherPanelOpen = $derived(
    !!$node.panel &&
      ![
        ResourcePanelType.DEFAULT,
        ResourcePanelType.NONE,
        ResourcePanelType.OVERVIEW,
        ResourcePanelType.CONTENT
      ].includes($node.panel as ResourcePanelType)
  );
  const panelHeaderHost = getPanelHeaderHost();
  /** The view switcher on top of the right panel. */
  const panelHeader = $derived(panelHeaderHost?.header);
  /** At the wide width the right panel sits beside the content, unless hidden or maximized. */
  const isRightPanelShown = $derived(
    !isMaximized && !isConstrainedWidth && !$rightPanelCollapsed
  );
  /** At a constrained width a view other than the content takes the body in its place. */
  const isPanelViewInBody = $derived(
    !isMaximized && isConstrainedWidth && isOtherPanelOpen
  );
  let contentRef = $state<MediaContentResolver | undefined>(undefined);

  function contextEventListener(event: string, data: any) {
    if (event === "pdf-trace-click" || event === "yt-trace-click") {
      if ($view.isPortrait && isRecordId(data.id)) {
        navigation.openResource(data.id, AccessMode.PAGE);
      } else {
        contentRef?.onTraceClick(data);
      }
    }
  }
  const contentContext = {
    publish: contextEventListener
  };
  setContext(Context.CONTENT, contentContext);

  function onAnnotation(annotations: any[]) {
    if ($node.contentType === NodeType.PDF && annotations) {
      node.update((current) => ({
        ...current,
        pdfAnnotations: annotations
      }));
    }
  }

  function onConfigUpdate(detail: any) {
    if ($node.contentType === NodeType.PDF && detail?.config)
      node.modify({
        config: {
          ...($node.config ?? {}),
          ...detail.config
        }
      });
  }
</script>

{#snippet resolver(imageClass: string)}
  <MediaContentResolver
    node={$node}
    bind:this={contentRef}
    bind:renderingDetails
    {imageClass}
    {onAnnotation}
    {onConfigUpdate}
  />
{/snippet}

{#snippet sizeText()}
  {#if renderingDetails?.originalWidth}
    {renderingDetails.originalWidth} × {renderingDetails.originalHeight}
  {/if}
{/snippet}

{#snippet printImage()}
  <div class="flex flex-col w-full h-full items-center justify-center gap-3 p-10">
    <div class="flex min-h-0 max-w-full items-center justify-center">
      {@render resolver(
        cn(
          "max-w-full max-h-full !object-contain border border-brs2 shadow-md bg-bgs1 p-2",
          $shape.isRounded ? "rounded-2xl" : "rounded-lg"
        )
      )}
    </div>
    <div class="flex items-center gap-2 text-b3 text-fgs3 shrink-0">
      <span class="text-fgs2 truncate max-w-80">{$node.label}</span>
      {#if renderingDetails?.originalWidth}
        <span>·</span>
        <span>{@render sizeText()}</span>
      {/if}
    </div>
  </div>
{/snippet}

<div class="flex w-full h-full cw:mb-8 tp:otop:pt-12">
  {#if isMaximized || !(isConstrainedWidth && isOtherPanelOpen)}
    <main
      class={cn("relative flex justify-center min-w-96 flex-1", {
        grow: $node.accessMode === AccessMode.PAGE || !$node.accessMode,
        "mt-16":
          $context.isEmbed &&
          $context.os === OperatingSystem.IOS &&
          $node.contentType === NodeType.VIDEO,
        "mb-16": $node.panel === ResourcePanelType.CONTENT
      })}
    >
      {#if $node.contentType === NodeType.IMAGE && $shape.isFramed}
        {@render printImage()}
      {:else}
        {@render resolver("!object-contain")}
      {/if}
    </main>
  {/if}
  {#if isRightPanelShown}
    <RightPanelSurface
      class="flex flex-col h-full shrink-0"
      testId="node-right-panel"
    >
      {#if panelHeader}
        {@render panelHeader()}
      {/if}
      <div class="flex flex-1 min-h-0">
        <MediaNodeRightPane
          {node}
          {accessMode}
          {renderingDetails}
          isHeadingShown={!panelHeader}
        />
      </div>
    </RightPanelSurface>
  {:else if isPanelViewInBody}
    <MediaNodeRightPane
      {node}
      {accessMode}
      {renderingDetails}
      isConstrainedWidth={true}
    />
  {/if}
</div>
