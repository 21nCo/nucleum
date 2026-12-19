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
  import { Variants } from "@iterbar/svelte";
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

  /** What a framed media note is, for its caption; undefined for other notes. */
  const mediaKind = $derived.by(() => {
    switch ($node.contentType) {
      case NodeType.VIDEO:
        return "Video";
      case NodeType.YOUTUBE_VIDEO:
      case NodeType.YOUTUBE_SHORT:
      case NodeType.YOUTUBE_BOOKMARK:
        return "YouTube";
      case NodeType.AUDIO:
        return "Audio";
      case NodeType.PDF:
        return "PDF";
      default:
        return undefined;
    }
  });
  /** A PDF or audio note fills the frame's height; a video keeps its own. */
  const isFillMedia = $derived(
    $node.contentType === NodeType.PDF || $node.contentType === NodeType.AUDIO
  );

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

{#snippet mediaCaption(isOnDark: boolean)}
  <div
    class={cn("flex items-center gap-2 text-b3 shrink-0 min-w-0", {
      "text-fgs3": !isOnDark,
      "text-white/60": isOnDark
    })}
  >
    <span
      class={cn("truncate max-w-96", {
        "text-fgs2": !isOnDark,
        "text-white/90": isOnDark
      })}
    >
      {$node.label}
    </span>
    <span>·</span>
    <span>{mediaKind}</span>
  </div>
{/snippet}

{#snippet printMedia()}
  <div class="flex flex-col w-full h-full items-center justify-center gap-3 p-10">
    <div
      class={cn(
        "flex flex-col w-full max-w-5xl overflow-hidden border border-brs2 shadow-md bg-bgs1 p-2",
        $shape.isRounded ? "rounded-2xl" : "rounded-lg",
        { "flex-1 min-h-0": isFillMedia }
      )}
    >
      {@render resolver(
        cn("w-full !object-contain", $shape.isRounded ? "rounded-xl" : "rounded")
      )}
    </div>
    {@render mediaCaption(false)}
  </div>
{/snippet}

{#snippet stageMedia()}
  <div class="flex w-full h-full p-4">
    <div
      class={cn(
        "flex flex-1 min-w-0 items-center justify-center p-8 bg-bgs2 overflow-hidden",
        $shape.isRounded ? "rounded-3xl" : "rounded-xl"
      )}
    >
      <div
        class={cn(
          "flex flex-col w-full max-w-5xl overflow-hidden bg-bgs1 shadow-sm",
          $shape.isRounded ? "rounded-2xl" : "rounded-lg",
          { "h-full": isFillMedia }
        )}
      >
        {@render resolver("w-full !object-contain")}
      </div>
    </div>
  </div>
{/snippet}

{#snippet theaterMedia()}
  <div class="flex w-full h-full p-4">
    <div
      class={cn(
        "flex flex-col flex-1 min-w-0 items-center justify-center gap-4 px-10 pt-10 pb-6 bg-[#141518] overflow-hidden",
        $shape.isRounded ? "rounded-3xl" : "rounded-xl"
      )}
    >
      <div
        class={cn(
          "flex flex-col w-full max-w-5xl overflow-hidden",
          $shape.isRounded ? "rounded-2xl" : "rounded-lg",
          { "flex-1 min-h-0 bg-bgs1": isFillMedia }
        )}
      >
        {@render resolver("w-full !object-contain")}
      </div>
      {@render mediaCaption(true)}
    </div>
  </div>
{/snippet}

{#snippet edgeMedia()}
  {@render resolver("!object-contain")}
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
      {:else if mediaKind && $shape.isFramed}
        <Variants
          slot="media-frame"
          variants={{
            print: { snippet: printMedia },
            stage: { snippet: stageMedia },
            theater: { snippet: theaterMedia },
            edge: { snippet: edgeMedia }
          }}
          descriptions={{
            print: "Like the image pick, after ClickUp: the player or document as a bordered card on the page, with a name and kind caption",
            stage: "After Evernote and Dropbox's PDF canvas: the media inside a soft rounded stage with room around it",
            theater: "After Riverside and MasterClass: a dark rounded stage around the media, with the caption below in light text",
            edge: "Today's media, edge to edge, for comparison"
          }}
          default="print"
        />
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
