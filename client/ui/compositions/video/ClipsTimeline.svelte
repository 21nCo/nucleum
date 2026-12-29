<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import FileView from "@21n/ui/compositions/files/FileView.svelte";
  import { formatSeconds } from "@21n/ui/elements/time/duration-format";
  import { TimeFormat } from "@21n/shared-utils/datetime/duration.type";
  import type { ClipsTimelineItem } from "@21n/ui/compositions/video/clips-timeline.type";

  /**
   * A video's bookmarks as a filmstrip under the player: large frames edge to
   * edge, the ones the video has passed in full colour and those ahead
   * dimmed, each with its time. A click on a frame seeks to it; hovering a
   * frame shows a small button that opens the bookmark. It holds no app
   * state, so the app and a browser extension can host it with their own
   * data and seek.
   */
  let {
    items,
    currentTime = 0,
    onSeek,
    onOpen = undefined,
    footerLabel = undefined
  }: {
    items: ClipsTimelineItem[];
    /** Seconds the video is at, which dims the bookmarks still ahead. */
    currentTime?: number;
    onSeek: (timestamp: number) => void;
    /** Opens a bookmark, when the host can show it. */
    onOpen?: ((item: ClipsTimelineItem, event: MouseEvent) => void) | undefined;
    /** Names the host in the footer, such as Memotron in the extension. */
    footerLabel?: string | undefined;
  } = $props();

  const sorted = $derived([...items].sort((a, b) => a.timestamp - b.timestamp));
  let trackEl = $state<HTMLElement | undefined>();
  let isPointerOver = $state(false);
  /** Keyboard focus is on a bookmark, which keeps its place while the video plays. */
  let isFocusWithin = $state(false);

  /**
   * Keeps the bookmark the video last passed in view while it plays, unless
   * the pointer or keyboard focus is on the filmstrip.
   */
  $effect(() => {
    if (!trackEl || isPointerOver || isFocusWithin || sorted.length === 0) return;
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
  <div
    bind:this={trackEl}
    class="flex items-stretch overflow-x-auto bg-bgs3"
    role="list"
    aria-label="Bookmarks"
    onpointerenter={() => (isPointerOver = true)}
    onpointerleave={() => (isPointerOver = false)}
    onfocusin={() => {
      isFocusWithin = true;
      trackEl?.scrollTo({ left: trackEl.scrollLeft, behavior: "instant" });
    }}
    onfocusout={(event) => {
      if (!trackEl?.contains(event.relatedTarget as Node | null)) isFocusWithin = false;
    }}
  >
    {#each sorted as item, index (item.id)}
      <div role="listitem" data-clip-index={index} class="group relative flex shrink-0">
        <Button
          style={ButtonStyle.GHOST}
          isBoxed={true}
          tooltip={item.label || `Seek to ${formatSeconds(item.timestamp, TimeFormat.CLOCK)}`}
          class="p-0! h-auto!"
          onclick={() => onSeek(item.timestamp)}
        >
          <span
            class={cn("relative flex w-36 h-20 shrink-0 overflow-hidden bg-bgs2", {
              "opacity-50": currentTime < item.timestamp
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
          <span
            class="absolute left-1 bottom-1 px-1.5 rounded-sm bg-bgs1 text-b4 text-fgs1 tabular-nums"
          >
            {formatSeconds(item.timestamp, TimeFormat.CLOCK)}
          </span>
        </Button>
        {#if onOpen}
          <div
            class="absolute top-1 right-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
          >
            <Button
              icon="ph:arrow-up-right"
              style={ButtonStyle.OUTLINED}
              variant={ButtonVariant.PRIMARY}
              size={Size.xs}
              isSquare={true}
              tooltip="Open bookmark"
              ariaLabel="Open bookmark"
              onclick={(event) => onOpen?.(item, event)}
            />
          </div>
        {/if}
      </div>
    {:else}
      <p class="flex items-center justify-center w-full h-20 text-b2 text-fgs3">
        No bookmarks in this video yet.
      </p>
    {/each}
  </div>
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
