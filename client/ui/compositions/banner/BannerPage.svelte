<script lang="ts" module>
  /** One saved item in a banner page's list. */
  export type BannerItem = {
    /** The item's id; an item without one is listed but doesn't open. */
    id: string;
    text: string;
    /** The small line under the text, such as a date or a place. */
    sub?: string;
    /** The highlight bar's colour, in a list of highlights. */
    accentColor?: string | undefined;
  };
</script>

<script lang="ts">
  import type { Snippet } from "svelte";
  import BannerItemRow from "@21n/ui/compositions/banner/BannerItemRow.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import {
    elementControlShape as shape,
    stageRadiusClass
  } from "@21n/ui/environment/control-shape";

  /**
   * A page for a source that saves items, such as a book or a profile: a
   * header band with its picture, kind, name, a few lines about it and an
   * open action, and the saved items listed below. The framed styles inset
   * the band with stage corners; the boxed style draws it edge to edge with
   * the action in a boxed cell.
   */
  let {
    eyebrow,
    title,
    subtitle = "",
    description = "",
    meta = "",
    align = "center",
    listHeading,
    items,
    isHighlightList = false,
    emptyText,
    media,
    action,
    onOpenItem
  }: {
    /** The kind of source, above its name, such as Kindle book. */
    eyebrow: string;
    title: string;
    /** The line under the name, such as an author or a handle. */
    subtitle?: string;
    /** A short paragraph, such as a profile's bio. */
    description?: string;
    /** A small line of counts and dates. */
    meta?: string;
    /**
     * How the picture and the text line up: `end` sits them on the band's
     * bottom with a two-line name, for a cover; `center` centres them with a
     * one-line name, for an avatar.
     */
    align?: "end" | "center";
    listHeading: string;
    items: BannerItem[];
    /** Draws each item with its highlight bar, as a list of highlights. */
    isHighlightList?: boolean;
    /** Shown in place of the list when there are no items. */
    emptyText: string;
    /** The source's picture, such as a cover or an avatar. */
    media: Snippet;
    /** The open action; the band draws its cell. */
    action: Snippet;
    onOpenItem: (event: MouseEvent, item: BannerItem) => void;
  } = $props();

  const isEndAligned = $derived(align === "end");
</script>

<div class="flex flex-col w-full h-full overflow-y-auto">
  <header
    class={cn(
      "flex gap-6 px-10 pt-10 pb-8 bg-bgs2 shrink-0",
      isEndAligned ? "items-end" : "items-center",
      stageRadiusClass($shape),
      {
        "m-4 mb-0": $shape.isFramed,
        "border-b border-brs2": !$shape.isFramed
      }
    )}
  >
    {@render media()}
    <div class={cn("flex flex-col gap-2 min-w-0", { "pb-1": isEndAligned })}>
      <span class="text-b3 text-fgs3">{eyebrow}</span>
      <h2
        class={cn(
          "text-h1 font-medium text-fgs1",
          isEndAligned ? "line-clamp-2" : "truncate"
        )}
      >
        {title}
      </h2>
      {#if subtitle}<span class="text-base text-fgs2">{subtitle}</span>{/if}
      {#if description}
        <p class="text-b2 text-fgs2 line-clamp-2 max-w-2xl">{description}</p>
      {/if}
      {#if meta}<span class="text-b3 text-fgs3">{meta}</span>{/if}
      <div
        class={cn(
          "flex",
          $shape.isFramed ? "pt-1 -ml-2" : "mt-1 h-10 border border-brs2 w-fit"
        )}
      >
        {@render action()}
      </div>
    </div>
  </header>
  <section class="flex flex-col gap-1 px-8 py-6">
    <h3 class="text-h5 font-medium text-fgs1 px-2 pb-2">{listHeading}</h3>
    {#each items as item, index (item.id || `#${index}`)}
      <BannerItemRow
        text={item.text}
        sub={item.sub}
        isAccented={isHighlightList}
        accentColor={item.accentColor}
        onclick={(event) => {
          if (item.id) onOpenItem(event, item);
        }}
      />
    {:else}
      <div class="px-2"><p class="text-b2 text-fgs3">{emptyText}</p></div>
    {/each}
  </section>
</div>
