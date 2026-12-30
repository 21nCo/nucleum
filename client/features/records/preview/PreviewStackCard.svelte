<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import {
    cardRadiusClass,
    elementControlShape as shape
  } from "@21n/ui/environment/control-shape";
  import type { Snippet } from "svelte";
  import CoverRenderer from "@nucleum/features/records/cover/CoverRenderer.svelte";
  import PreviewGlyph from "./PreviewGlyph.svelte";
  import PreviewMedia from "./PreviewMedia.svelte";
  import type {
    PreviewImages,
    PreviewItem
  } from "./record-preview.utils";

  /**
   * Album look: a record's first three items as cards stacked on its cover
   * (or a tint without one); on hover the back cards fan out.
   */
  let {
    items,
    isLoading = false,
    isFailed = false,
    images = {},
    emptyText,
    cover = undefined,
    caption,
    size = Size.md,
    isSelected = false,
    onClick = undefined
  }: {
    items: PreviewItem[];
    /** The items are still loading: show the cover without the empty box. */
    isLoading?: boolean;
    /** The items could not be loaded: show the cover and caption only. */
    isFailed?: boolean;
    images?: PreviewImages;
    /** Shown in place of the cover when there are no items. */
    emptyText: string;
    /** The record's cover, drawn behind the cards when it has one. */
    cover?: string | undefined;
    /** The title row under the cover. */
    caption: Snippet;
    size?: Size.sm | Size.md;
    isSelected?: boolean;
    onClick?: ((event: MouseEvent) => void) | undefined;
  } = $props();

  const cards = $derived(items.slice(0, 3));
  const backToFront = $derived(
    cards.map((card, depth) => ({ card, depth })).reverse()
  );
  const cardPlacement = [
    "notouch:group-hover/preview:-translate-y-0.5",
    "-rotate-6 -translate-x-8 translate-y-1 notouch:group-hover/preview:rotate-[-8deg] notouch:group-hover/preview:-translate-x-10",
    "rotate-6 translate-x-8 translate-y-1 notouch:group-hover/preview:rotate-[8deg] notouch:group-hover/preview:translate-x-10"
  ];
</script>

<UnstyledButton
  class={cn(
    "userdata ph-no-capture group/preview flex flex-col w-full text-left border overflow-hidden transition-colors",
    cardRadiusClass($shape),
    size === Size.sm ? "h-44" : "h-[15.2rem]",
    isSelected ? "border-aps1" : "border-brs2 notouch:hover:border-brs4"
  )}
  onclick={onClick}
>
  <div
    class="relative flex flex-1 min-h-0 items-center justify-center bg-bgs3 overflow-hidden"
  >
    {#if cover}
      <CoverRenderer
        {cover}
        isLazyLoad={true}
        class="userdata absolute inset-0 w-full h-full object-cover"
      />
    {/if}
    {#if isFailed && cards.length === 0}
      <span class="sr-only">Preview unavailable</span>
    {:else if isLoading && cards.length === 0}
      <span class="sr-only">Loading</span>
    {:else if cards.length === 0}
      <div
        class={cn(
          "flex items-center justify-center w-28 h-28 max-h-[70%] border border-dashed border-fgs4 text-b3 text-fgs3",
          $shape.isRounded ? "rounded-xl" : "rounded-md"
        )}
      >
        {emptyText}
      </div>
    {:else}
      {#each backToFront as { card, depth } (card.id)}
        <div
          class={cn(
            "userdata absolute flex flex-col justify-between w-28 h-32 max-h-[78%] p-2.5 bg-bgs1 border border-brs2 shadow-xs transition-transform duration-200",
            $shape.isRounded ? "rounded-xl" : "rounded-md",
            cardPlacement[depth]
          )}
        >
          {#if images[card.id]}
            <PreviewMedia
              item={card}
              image={images[card.id]}
              class={cn(
                "relative -mx-1.5 -mt-1.5 h-3/5 shrink-0",
                $shape.isRounded ? "rounded-lg" : "rounded-xs"
              )}
            />
          {:else}
            <PreviewGlyph item={card} size={Size.md} />
          {/if}
          <span
            class={cn("text-b4 text-fgs2 wrap-break-word", {
              "line-clamp-2": !!images[card.id],
              "line-clamp-3": !images[card.id]
            })}
          >
            {card.label}
          </span>
          <div
            class={cn(
              "absolute inset-0 rounded-[inherit] pointer-events-none transition-opacity duration-200 notouch:group-hover/preview:opacity-0",
              depth > 0 ? "bg-bgs1/50" : "bg-bgs1/25"
            )}
          ></div>
        </div>
      {/each}
    {/if}
  </div>
  <div class="flex items-center px-3 py-2 bg-bgs1 border-t border-brs2">
    {@render caption()}
  </div>
</UnstyledButton>
