<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import { webNodeTypeList } from "@nucleum/features/memory/node/node.type";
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
  import { getPanelRailHost } from "@nucleum/features/records/panel-rail-host.svelte";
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
  const panelRailHost = getPanelRailHost();
  /** The view switcher rail at the right edge of the content, before the side panel. */
  const panelRail = $derived(isMaximized ? undefined : panelRailHost?.rail);
  /** The side panel beside the content: hidden when maximized, and at a constrained width unless another panel is open. */
  const isRightPaneShown = $derived(
    !isMaximized && (!isConstrainedWidth || isOtherPanelOpen)
  );
  /** The switcher sits on top of the side panel instead of beside it, and only while the side panel shows. */
  const isPanelSwitcherOnTop = $derived(
    !!panelRail && panelRailHost?.placement === "top"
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

<div class="flex w-full h-full cw:mb-8 tp:otop:pt-12">
  {#if isMaximized || !(isConstrainedWidth && isOtherPanelOpen)}
    <main
      class={cn("relative flex justify-center min-w-96 flex-1", {
        "border-r border-brs2":
          !panelRail &&
          !isMaximized &&
          ($node.panel ||
            (webNodeTypeList.includes($node?.contentType) &&
              !isConstrainedWidth)),
        grow: $node.accessMode === AccessMode.PAGE || !$node.accessMode,
        "mt-16":
          $context.isEmbed &&
          $context.os === OperatingSystem.IOS &&
          $node.contentType === NodeType.VIDEO,
        "mb-16": $node.panel === ResourcePanelType.CONTENT
      })}
    >
      <MediaContentResolver
        node={$node}
        bind:this={contentRef}
        bind:renderingDetails
        {onAnnotation}
        {onConfigUpdate}
      />
    </main>
  {/if}
  {#if isPanelSwitcherOnTop && panelRail}
    {#if isRightPaneShown}
      <div
        class={cn("flex flex-col h-full border-l border-brs2", {
          "shrink-0": !isConstrainedWidth,
          "flex-1 min-w-0": isConstrainedWidth
        })}
      >
        {@render panelRail()}
        <div class="flex flex-1 min-h-0">
          <MediaNodeRightPane
            {node}
            {accessMode}
            {renderingDetails}
            {isConstrainedWidth}
          />
        </div>
      </div>
    {/if}
  {:else if panelRail}
    <div
      class={cn("flex shrink-0 h-full", {
        "border-r border-brs2": isRightPaneShown
      })}
    >
      {@render panelRail()}
    </div>
  {/if}
  {#if isRightPaneShown && !isPanelSwitcherOnTop}
    <div
      class={cn({
        contents: !panelRail || !isConstrainedWidth,
        "flex flex-1 min-w-0 h-full": !!panelRail && isConstrainedWidth
      })}
    >
      <MediaNodeRightPane
        {node}
        {accessMode}
        {renderingDetails}
        {isConstrainedWidth}
      />
    </div>
  {/if}
</div>
