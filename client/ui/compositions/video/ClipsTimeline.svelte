<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import FileView from "@21n/ui/compositions/files/FileView.svelte";
  import { formatSeconds } from "@21n/ui/elements/time/duration-format";
  import { TimeFormat } from "@21n/shared-utils/datetime/duration.type";
  import type { ClipsTimelineItem } from "@21n/ui/compositions/video/clips-timeline.type";

  /**
   * A video's bookmarks as a horizontal timeline under the player, as the
   * Memotron clipper draws it: each bookmark shows its frame, time and label,
   * a solid line once the video has passed it and a dashed one before; a
   * click seeks to it. It holds no app state, so the app and a browser
   * extension can host it with their own data and seek.
   */
  let {
    items,
    currentTime = 0,
    onSeek,
    onOpen = undefined,
    footerLabel = undefined,
    look = "strip"
  }: {
    items: ClipsTimelineItem[];
    /** Seconds the video is at, which marks bookmarks as passed. */
    currentTime?: number;
    onSeek: (timestamp: number) => void;
    /** Opens a bookmark, when the host can show it. */
    onOpen?: ((item: ClipsTimelineItem, event: MouseEvent) => void) | undefined;
    /** Names the host in the footer, such as Memotron in the extension. */
    footerLabel?: string | undefined;
    /**
     * How the bookmarks draw:
     * - strip: the clipper's row of small frames with labels;
     * - filmstrip: large frames edge to edge like a film reel, the passed
     *   ones in full colour and those ahead dimmed;
     * - cards: frames as cards in a grid, the time and text under each;
     * - chapters: a vertical list of frames beside their time and text.
     */
    look?: "strip" | "filmstrip" | "cards" | "chapters";
  } = $props();

  const sorted = $derived([...items].sort((a, b) => a.timestamp - b.timestamp));
  let trackEl = $state<HTMLElement | undefined>();
  let isPointerOver = $state(false);

  /** Keeps the bookmark the video last passed in view while it plays. */
  $effect(() => {
    if (!trackEl || isPointerOver || sorted.length === 0) return;
    const next = sorted.findIndex((item) => item.timestamp > currentTime);
    const index = next === -1 ? sorted.length - 1 : Math.max(0, next - 1);
    const el = trackEl.querySelector<HTMLElement>(`[data-clip-index="${index}"]`);
    if (!el) return;
    trackEl.scrollTo({
      left: Math.max(0, el.offsetLeft - trackEl.clientWidth / 2 + el.offsetWidth / 2),
      behavior: "smooth"
    });
  });
</script>

<div
  class={cn("flex flex-col w-full border border-brs2 bg-bgs1 overflow-hidden", {
    "rounded-2xl": $shape.isRounded,
    "rounded-lg": $shape.isFramed && !$shape.isRounded
  })}
  data-testid="clips-timeline"
>
  {#snippet frame(item: ClipsTimelineItem, sizeClass: string, isDimmed = false)}
    <span
      class={cn("relative flex shrink-0 overflow-hidden bg-bgs2", sizeClass, {
        "opacity-50": isDimmed
      })}
    >
      {#if item.thumbnailFileId}
        <FileView
          id={item.thumbnailFileId}
          isUseThumbnailIfAvailable={true}
          isLazyLoad={true}
          class="w-full h-full object-cover"
        />
      {/if}
    </span>
  {/snippet}

  {#if look === "filmstrip"}
    <div bind:this={trackEl} class="flex items-stretch overflow-x-auto bg-fgs1" role="list" aria-label="Bookmarks"
      onpointerenter={() => (isPointerOver = true)}
      onpointerleave={() => (isPointerOver = false)}>
      {#each sorted as item, index (item.id)}
        <div role="listitem" data-clip-index={index} class="flex shrink-0">
          <Button
            style={ButtonStyle.GHOST}
            isBoxed={true}
            tooltip={item.label || `Seek to ${formatSeconds(item.timestamp, TimeFormat.CLOCK)}`}
            class="!p-0 !h-auto"
            onclick={() => onSeek(item.timestamp)}
          >
            <span class="relative flex flex-col">
              {@render frame(item, "w-36 h-20", currentTime < item.timestamp)}
              <span class="absolute left-1 bottom-1 px-1.5 rounded bg-fgs1 text-b4 text-bgs1 tabular-nums">
                {formatSeconds(item.timestamp, TimeFormat.CLOCK)}
              </span>
            </span>
          </Button>
        </div>
      {:else}
        <p class="flex items-center justify-center w-full h-20 text-b2 text-bgs4">No bookmarks in this video yet.</p>
      {/each}
    </div>
  {:else if look === "cards"}
    <div class="grid grid-cols-4 gap-3 p-3 max-h-80 overflow-y-auto" role="list" aria-label="Bookmarks">
      {#each sorted as item (item.id)}
        <div role="listitem" class="flex flex-col">
          <Button
            style={ButtonStyle.GHOST}
            isExpandToFullWidth={true}
            tooltip={`Seek to ${formatSeconds(item.timestamp, TimeFormat.CLOCK)}`}
            class="!h-auto !p-1 flex-col !items-start gap-1.5"
            onclick={() => onSeek(item.timestamp)}
          >
            {#if item.thumbnailFileId}
              {@render frame(item, "w-full aspect-video rounded")}
            {/if}
            <span class="text-b3 text-fgs2 tabular-nums">{formatSeconds(item.timestamp, TimeFormat.CLOCK)}</span>
            {#if item.label}<span class="text-b2 text-fgs1 line-clamp-2 text-left">{item.label}</span>{/if}
          </Button>
        </div>
      {:else}
        <p class="col-span-4 text-b2 text-fgs3">No bookmarks in this video yet.</p>
      {/each}
    </div>
  {:else if look === "chapters"}
    <div class="flex flex-col max-h-80 overflow-y-auto py-1" role="list" aria-label="Bookmarks">
      {#each sorted as item (item.id)}
        {@const isCurrent = currentTime >= item.timestamp &&
          !sorted.some((other) => other.timestamp > item.timestamp && other.timestamp <= currentTime)}
        <div role="listitem" class="flex items-center pr-2">
          <Button
            style={ButtonStyle.GHOST}
            isExpandToFullWidth={true}
            tooltip={`Seek to ${formatSeconds(item.timestamp, TimeFormat.CLOCK)}`}
            class={cn("!h-auto !justify-start gap-3 py-2 px-3", { "bg-bgs2": isCurrent })}
            onclick={() => onSeek(item.timestamp)}
          >
            {#if item.thumbnailFileId}
              {@render frame(item, "w-24 h-14 rounded")}
            {/if}
            <span class="flex flex-col gap-0.5 min-w-0 text-left">
              <span class="text-b3 tabular-nums {isCurrent ? 'text-aps1' : 'text-fgs3'}">
                {formatSeconds(item.timestamp, TimeFormat.CLOCK)}
              </span>
              {#if item.label}<span class="text-b2 text-fgs1 line-clamp-2">{item.label}</span>{/if}
            </span>
          </Button>
          {#if onOpen}
            <Button
              icon="ph:arrow-up-right"
              style={ButtonStyle.GHOST}
              size={Size.sm}
              isSquare={true}
              tooltip="Open bookmark"
              ariaLabel="Open bookmark"
              onclick={(event) => onOpen?.(item, event)}
            />
          {/if}
        </div>
      {:else}
        <p class="px-3 py-4 text-b2 text-fgs3">No bookmarks in this video yet.</p>
      {/each}
    </div>
  {:else}
  <div
    bind:this={trackEl}
    class="flex items-stretch h-20 overflow-x-auto"
    role="list"
    aria-label="Bookmarks"
    onpointerenter={() => (isPointerOver = true)}
    onpointerleave={() => (isPointerOver = false)}
  >
    {#each sorted as item, index (item.id)}
      {@const isPassed = currentTime >= item.timestamp}
      <div
        role="listitem"
        data-clip-index={index}
        class={cn("flex items-center shrink-0 max-w-72 pr-1 border-b border-r border-r-brs2", {
          "border-solid border-fgs4": isPassed,
          "border-dashed border-brs3": !isPassed
        })}
      >
        <Button
          style={ButtonStyle.GHOST}
          isBoxed={true}
          tooltip={`Seek to ${formatSeconds(item.timestamp, TimeFormat.CLOCK)}`}
          class="!justify-start gap-3 min-w-0 pl-3 pr-2"
          onclick={() => onSeek(item.timestamp)}
        >
          {#if item.thumbnailFileId}
            <span class="relative flex shrink-0 w-20 h-12 overflow-hidden rounded bg-bgs2">
              <FileView
                id={item.thumbnailFileId}
                isUseThumbnailIfAvailable={true}
                isLazyLoad={true}
                class="w-full h-full object-cover"
              />
              <span
                class="absolute bottom-0 inset-x-0 px-1 bg-bgs2 text-b4 text-fgs2 tabular-nums text-center"
              >
                {formatSeconds(item.timestamp, TimeFormat.CLOCK)}
              </span>
            </span>
          {/if}
          <span class="flex flex-col gap-1 min-w-0 text-left">
            {#if !item.thumbnailFileId}
              <span
                class={cn("tabular-nums", item.label ? "text-b3 text-fgs3" : "text-b2 text-fgs1")}
              >
                {formatSeconds(item.timestamp, TimeFormat.CLOCK)}
              </span>
            {/if}
            {#if item.label}
              <span
                class={cn("text-b2 text-fgs1", item.thumbnailFileId ? "line-clamp-2" : "line-clamp-1")}
              >
                {item.label}
              </span>
            {/if}
            {#if item.hasNotes || item.linkCount}
              <span class="flex items-center gap-1.5 text-b3 text-fgs3">
                {#if item.hasNotes}<Icon icon="note" size={Size.xs} />{/if}
                {#if item.linkCount}
                  <Icon icon="link" size={Size.xs} />{item.linkCount}
                {/if}
              </span>
            {/if}
          </span>
        </Button>
        {#if onOpen}
          <Button
              icon="ph:arrow-up-right"
              style={ButtonStyle.GHOST}
              size={Size.sm}
              isSquare={true}
              tooltip="Open bookmark"
              ariaLabel="Open bookmark"
              onclick={(event) => onOpen?.(item, event)}
            />
        {/if}
      </div>
    {:else}
      <p class="flex items-center justify-center w-full text-b2 text-fgs3">
        No bookmarks in this video yet.
      </p>
    {/each}
  </div>
  {/if}
  <div
    class="flex items-center justify-between gap-2 px-3 py-1 border-t border-brs2 bg-bgs2 text-b3 text-fgs3 tabular-nums"
  >
    <span>
      {formatSeconds(currentTime, TimeFormat.CLOCK)} ·
      {sorted.length
        ? `${sorted.length} bookmark${sorted.length === 1 ? "" : "s"}`
        : "No bookmarks"}
    </span>
    {#if footerLabel}<span>{footerLabel}</span>{/if}
  </div>
</div>
