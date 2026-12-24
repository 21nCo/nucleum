<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import { type IActiveNodeStore } from "@nucleum/features/memory/node/node.store";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import { cn } from "@21n/ui/environment/presentation";
  import MediaNodeRightPane from "@nucleum/features/memory/node/rightPanel/MediaNodeRightPane.svelte";
  import { setContext, type Snippet } from "svelte";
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
  import {
    elementControlShape as shape,
    cardRadiusClass
  } from "@21n/ui/environment/control-shape";
  import StageFrame from "@21n/ui/compositions/media/StageFrame.svelte";
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";
  import { MemotronAction } from "@nucleum/features/memory/memory-action.enum";
  import FileView from "@21n/ui/compositions/files/FileView.svelte";
  import FileUploadFailedIndicator from "@nucleum/features/memory/node/content/FileUploadFailedIndicator.svelte";
  import { fileStore } from "@nucleum/shared-state/files/file.store";
  import WebPageLook from "@nucleum/features/memory/node/content/web/WebPageLook.svelte";
  import ClipLook from "@nucleum/features/memory/node/content/web/ClipLook.svelte";
  import GistLook from "@nucleum/features/memory/node/content/web/GistLook.svelte";
  import KindleBookLook from "@nucleum/features/memory/node/content/web/KindleBookLook.svelte";
  import ProfileLook from "@nucleum/features/memory/node/content/web/ProfileLook.svelte";
  import { socialProfileNodeTypeList } from "@nucleum/features/memory/node/node.type";
  import ClipsTimeline from "@21n/ui/compositions/video/ClipsTimeline.svelte";
  import type { ClipsTimelineItem } from "@21n/ui/compositions/video/clips-timeline.type";
  import { onMount } from "svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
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
  let mainEl = $state<HTMLElement | undefined>();
  /** Shows an image or video at full size in the app's modal layer. */
  function openMediaViewer(
    src: string,
    kind: "image" | "video",
    video?: HTMLVideoElement
  ) {
    requireCommandHost().runAction(MemotronAction.MEDIA_VIEWER, {
      componentParams: {
        src,
        kind,
        label: $node.label ?? "",
        startTime: video?.currentTime ?? 0,
        onClose: video
          ? (seconds: number) => {
              video.currentTime = seconds;
            }
          : undefined
      }
    });
  }

  /** The screenshot's file record, as the note stores it. */
  const screenshotSource = $derived(
    $node.contentType === NodeType.WEB_SCREENSHOT
      ? ($node.body as { file?: string } | undefined)?.file
      : undefined
  );
  /** The screenshot's FileFn upload id, which its upload failure notice watches. */
  let screenshotUploadId = $state<string | undefined>(undefined);
  $effect(() => {
    const source = screenshotSource;
    screenshotUploadId = undefined;
    if (!source) return;
    let isCurrent = true;
    void fileStore.refresh(source).then((file) => {
      if (isCurrent) screenshotUploadId = file?.fileId ?? undefined;
    });
    return () => {
      isCurrent = false;
    };
  });

  /** An image or screenshot note, whose image opens at full size. */
  const isImageNote = $derived(
    $node.contentType === NodeType.IMAGE ||
      $node.contentType === NodeType.WEB_SCREENSHOT
  );

  /** Opens an image note's image over the app when it is clicked. */
  function onMainClick(event: MouseEvent) {
    if (!isImageNote) return;
    const target = event.target;
    if (!(target instanceof HTMLImageElement) || !target.currentSrc) return;
    openMediaViewer(target.currentSrc, "image");
  }

  /**
   * Opens the note's image, or its video where the player is, over the app.
   * A click on the player itself plays it.
   */
  function openFullSize() {
    const video = mainEl?.querySelector("video");
    if (video?.currentSrc) {
      video.pause();
      openMediaViewer(video.currentSrc, "video", video);
      return;
    }
    const image = mainEl?.querySelector("img");
    if (image?.currentSrc) openMediaViewer(image.currentSrc, "image");
  }

  /**
   * At the wide width with the right panel hidden, the button that shows it
   * again sits over the content's top-right corner, so buttons placed there
   * move down below it.
   */
  const isTopRightCovered = $derived(
    !isMaximized && !isConstrainedWidth && $rightPanelCollapsed
  );

  /**
   * Links and Activity open wider than the overview; every other view keeps
   * the overview's width. The surface holds the width, so a change of view
   * slides between two fixed widths.
   */
  const isWidePanel = $derived(
    $node.panel === ResourcePanelType.LINKS ||
      $node.panel === ResourcePanelType.ACTIVITY
  );

  /** What a framed media note is, for its caption; undefined for other notes. */
  const mediaKind = $derived.by(() => {
    switch ($node.contentType) {
      case NodeType.VIDEO:
        return "Video";
      case NodeType.YOUTUBE_VIDEO:
      case NodeType.YOUTUBE_SHORT:
      case NodeType.YOUTUBE_BOOKMARK:
        return "YouTube";
      case NodeType.PDF:
        return "PDF";
      default:
        return undefined;
    }
  });
  /** A video or YouTube note: its body shows the stage look and its bookmarks. */
  const isVideoNote = $derived(mediaKind === "Video" || mediaKind === "YouTube");
  /** The video's bookmarks, for the clips timeline under it. */
  const videoClips = $derived<ClipsTimelineItem[]>(
    (Array.isArray(($node as any).clips) ? ($node as any).clips : [])
      .filter(
        (clip: any) =>
          [
            NodeType.YOUTUBE_BOOKMARK,
            NodeType.WEB_VIDEO_BOOKMARK,
            NodeType.VIDEO_BOOKMARK
          ].includes(clip?.contentType) &&
          typeof clip?.body?.timestamp === "number"
      )
      .map((clip: any) => ({
        id: String(clip.id),
        timestamp: clip.body.timestamp,
        label: [clip.label, clip.text, clip.notes]
          .map((value) => (typeof value === "string" ? value.trim() : ""))
          .find(Boolean),
        thumbnailFileId: clip.body.thumbnail || undefined
      }))
  );
  /** Seconds the video is at, read once a second while the note is open. */
  let videoTime = $state(0);

  function readVideoTime() {
    const video = mainEl?.querySelector("video");
    videoTime = video ? video.currentTime : (contentRef?.getCurrentTime() ?? 0);
  }

  onMount(() => {
    const timer = setInterval(() => {
      if (isVideoNote) readVideoTime();
    }, 1000);
    return () => clearInterval(timer);
  });

  /** Seeks the note's own video, or its YouTube player, to `timestamp`. */
  function seekVideo(timestamp: number) {
    const video = mainEl?.querySelector("video");
    if (video) {
      video.currentTime = timestamp;
      void video.play();
    } else {
      contentRef?.onTraceClick({ id: $node.id, timestamp: Math.max(timestamp, 0.01) });
    }
    videoTime = timestamp;
  }

  /** A PDF fills the frame's height; a video keeps its own. */
  const isFillMedia = $derived($node.contentType === NodeType.PDF);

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

{#snippet printFrame(media: Snippet<[string]>)}
  <div class="flex flex-col w-full h-full items-center justify-center gap-3 p-10">
    <div class="flex min-h-0 max-w-full items-center justify-center">
      {@render media(
        cn(
          "max-w-full max-h-full !object-contain border border-brs2 shadow-md bg-bgs1 p-2",
          cardRadiusClass($shape)
        )
      )}
    </div>
    <div class="flex items-center gap-2 text-b3 text-fgs3 shrink-0">
      <span class="text-fgs2 truncate max-w-80">{$node.label}</span>
      {#if renderingDetails?.originalWidth}
        <span>·</span>
        <span>{renderingDetails.originalWidth} × {renderingDetails.originalHeight}</span>
      {/if}
    </div>
    {#if $node.contentType === NodeType.WEB_SCREENSHOT}
      <FileUploadFailedIndicator
        fileId={screenshotUploadId}
        class="w-fit"
      />
    {/if}
  </div>
{/snippet}

{#snippet printedScreenshot(className: string)}
  {@const file = ($node.body as { file?: string } | undefined)?.file}
  {#if file}
    <FileView id={file} bind:renderingDetails class={className} />
  {/if}
{/snippet}

{#snippet todayContent()}
  {@render resolver("!object-contain")}
{/snippet}

{#snippet stageMedia()}
  <StageFrame
    class="flex flex-1 min-w-0 justify-center p-8 bg-bgs2 overflow-auto"
  >
    <div
      class={cn(
        "flex flex-col w-full max-w-5xl my-auto overflow-hidden bg-bgs1 shadow-sm",
        cardRadiusClass($shape),
        { "h-full": isFillMedia }
      )}
    >
      {@render resolver("w-full !object-contain")}
    </div>
  </StageFrame>
{/snippet}

<div class="flex w-full h-full cw:mb-8 tp:otop:pt-12">
  {#if isMaximized || !(isConstrainedWidth && isOtherPanelOpen)}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <main
      bind:this={mainEl}
      onclick={onMainClick}
      class={cn("relative flex justify-center min-w-96 flex-1", {
        "[&_img]:cursor-zoom-in": isImageNote,
        grow: $node.accessMode === AccessMode.PAGE || !$node.accessMode,
        "mt-16":
          $context.isEmbed &&
          $context.os === OperatingSystem.IOS &&
          $node.contentType === NodeType.VIDEO,
        "mb-16": $node.panel === ResourcePanelType.CONTENT
      })}
    >
      {#if $node.contentType === NodeType.IMAGE && $shape.isFramed}
        {@render printFrame(resolver)}
      {:else if $node.contentType === NodeType.WEB_TEXT_BOOKMARK || $node.contentType === NodeType.KINDLE_HIGHLIGHT}
        <div class="flex w-full h-full items-center justify-center">
          <ClipLook node={$node} />
        </div>
      {:else if $node.contentType === NodeType.WEB_SCREENSHOT && $shape.isFramed}
        {@render printFrame(printedScreenshot)}
      {:else if socialProfileNodeTypeList.has($node.contentType) || $node.contentType === NodeType.YOUTUBE_CHANNEL}
        <ProfileLook node={$node} clips={($node as any).clips} />
      {:else if $node.contentType === NodeType.WEB_PAGE}
        <WebPageLook node={$node as any} {isTopRightCovered} />
      {:else if $node.contentType === NodeType.GIST}
        <GistLook node={$node} code={todayContent} />
      {:else if $node.contentType === NodeType.KINDLE_BOOK}
        <KindleBookLook node={$node} clips={($node as any).clips} />
      {:else if isVideoNote}
        <div class="flex flex-col w-full h-full">
          <div class="flex flex-1 min-h-0 overflow-auto">
            {#if $shape.isFramed}
              {@render stageMedia()}
            {:else}
              {@render resolver("!object-contain")}
            {/if}
          </div>
          {#if $node.contentType !== NodeType.YOUTUBE_BOOKMARK}
          <div class={cn("shrink-0", { "px-4 pb-4": $shape.isFramed })}>
            <ClipsTimeline
              items={videoClips}
              currentTime={videoTime}
              onSeek={seekVideo}
              onOpen={(item, event) => navigation.resourceClickHandler(event, item.id)}
            />
          </div>
          {/if}
        </div>
      {:else if mediaKind && $shape.isFramed}
        {@render stageMedia()}
      {:else}
        {@render resolver("!object-contain")}
      {/if}
      {#if $node.contentType === NodeType.VIDEO || isImageNote}
        <div class={cn("absolute right-4", isTopRightCovered ? "top-14" : "top-4")}>
          <Button
            icon="ph:arrows-out"
            style={ButtonStyle.OUTLINED}
            size={Size.sm}
            isSquare={true}
            tooltip={isImageNote ? "Open full size" : "Open full screen"}
            ariaLabel={isImageNote ? "Open image at full size" : "Open video full screen"}
            onclick={openFullSize}
          />
        </div>
      {/if}
    </main>
  {/if}
  {#if isRightPanelShown}
    <RightPanelSurface
      class={cn(
        "flex flex-col h-full shrink-0 transition-[width] duration-300 ease-in-out",
        isWidePanel ? "w-[40rem]" : "w-[28rem]"
      )}
      testId="node-right-panel"
      header={panelHeader}
    >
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
