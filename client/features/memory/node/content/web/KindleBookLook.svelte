<script lang="ts">
  import BannerPage, {
    type BannerItem
  } from "@21n/ui/compositions/banner/BannerPage.svelte";
  import { formatShortDate } from "@21n/shared-utils/datetime/date-formatting";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { highlightStore } from "@nucleum/features/memory/common/highlighters/highlight.store";
  import ImagePreview from "@nucleum/features/memory/node/content/ImagePreview.svelte";
  import OpenLinkButton from "@nucleum/features/memory/node/content/web/OpenLinkButton.svelte";
  import type { SavedItemsLookProps } from "@nucleum/features/memory/node/content/web/saved-items-look";
  import {
    hideHighlightColors,
    resolveClipHighlightColor,
    resolveKindlePlace
  } from "@nucleum/features/memory/node/content/web/clip-highlight";

  /**
   * A Kindle book's page: a banner with the cover, title, author and dates,
   * and the book's highlights listed below it.
   */
  let { node, clips = undefined }: SavedItemsLookProps = $props();

  const cover = $derived<string | undefined>(node.body?.imageUrl || undefined);
  const highlights = $derived<BannerItem[]>(
    (Array.isArray(clips) ? clips : []).map((item) => ({
      id: item?.id ? String(item.id) : "",
      text: item?.text || item?.body?.text || "",
      sub: resolveKindlePlace(item),
      accentColor: $hideHighlightColors
        ? undefined
        : resolveClipHighlightColor(item, $highlightStore?.highlighters, 1)
    }))
  );
  const lastAnnotated = $derived(formatShortDate(node.body?.lastAnnotatedDate));
  const meta = $derived(
    [
      highlights.length
        ? `${highlights.length} highlight${highlights.length === 1 ? "" : "s"}`
        : "",
      lastAnnotated ? `Last annotated ${lastAnnotated}` : ""
    ]
      .filter(Boolean)
      .join(" · ")
  );
</script>

{#snippet bookCover()}
  {#if cover}
    <ImagePreview
      src={cover}
      class="w-32 aspect-[2/3] object-cover rounded-sm shadow-md shrink-0"
    />
  {:else}
    <div
      class="flex items-end w-32 aspect-[2/3] p-3 rounded-sm shadow-md shrink-0 bg-bgs3 text-b3 text-fgs2"
    >
      {node.label}
    </div>
  {/if}
{/snippet}

{#snippet openButton()}
  <OpenLinkButton url={node.url} label="Open in Kindle" />
{/snippet}

<BannerPage
  eyebrow="Kindle book"
  title={node.label}
  subtitle={node.body?.author ?? ""}
  {meta}
  align="end"
  listHeading="Highlights"
  items={highlights}
  isHighlightList={true}
  emptyText="No highlights from this book yet."
  media={bookCover}
  action={openButton}
  onOpenItem={(event, item) => navigation.resourceClickHandler(event, item.id)}
/>
