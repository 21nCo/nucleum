<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { highlightStore } from "@nucleum/features/memory/common/highlighters/highlight.store";
  import ImagePreview from "@nucleum/features/memory/node/content/ImagePreview.svelte";
  import { resolveClipHighlightColor } from "@nucleum/features/memory/node/content/web/clip-highlight";

  /**
   * How a Kindle book's page draws the book:
   * - banner: a header band with the cover, title, author and dates, and the
   *   book's highlights listed below it;
   * - centered: the cover large and centred, with the title, author and
   *   dates under it;
   * - highlights: a compact header, then the book's highlights as cards.
   */
  type KindleBookLookName = "banner" | "centered" | "highlights";

  let {
    node,
    clips = undefined,
    look
  }: {
    node: any;
    /**
     * The book's highlights. Passed apart from `node` because the note's
     * store fills them in after the page opens, on the same node object.
     */
    clips?: any[] | undefined;
    look: KindleBookLookName;
  } = $props();

  const author = $derived<string>(node.body?.author ?? "");
  const cover = $derived<string | undefined>(node.body?.imageUrl || undefined);
  const highlights = $derived<any[]>(Array.isArray(clips) ? clips : []);
  const lastAnnotated = $derived(
    node.body?.lastAnnotatedDate
      ? new Date(node.body.lastAnnotatedDate).toLocaleDateString(undefined, {
          day: "numeric",
          month: "short",
          year: "numeric"
        })
      : ""
  );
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

  function highlightText(item: any) {
    return item?.text || item?.body?.text || "";
  }

  function highlightPlace(item: any) {
    return [
      item?.body?.page ? `Page ${item.body.page}` : "",
      item?.body?.location ? `Location ${item.body.location}` : ""
    ]
      .filter(Boolean)
      .join(" · ");
  }

  function openHighlight(event: MouseEvent, item: any) {
    if (item?.id) navigation.resourceClickHandler(event, item.id);
  }

  function openInKindle() {
    if (node.url) navigation.openLink(node.url);
  }
</script>

{#snippet bookCover(className: string)}
  {#if cover}
    <ImagePreview
      src={cover}
      class={cn(className, "object-cover rounded-sm shadow-md shrink-0")}
    />
  {:else}
    <div
      class={cn(
        className,
        "flex items-end p-3 rounded-sm shadow-md shrink-0 bg-bgs3 text-b3 text-fgs2"
      )}
    >
      {node.label}
    </div>
  {/if}
{/snippet}

{#snippet openButton()}
  {#if node.url}
    <Button
      label="Open in Kindle"
      icon="ph:arrow-up-right"
      style={ButtonStyle.GHOST}
      variant={ButtonVariant.PRIMARY}
      size={Size.sm}
      tooltip={node.url}
      onclick={openInKindle}
    />
  {/if}
{/snippet}

{#snippet highlightRow(item: any)}
  {@const color = resolveClipHighlightColor(item, $highlightStore?.highlighters, 1)}
  <Button
    style={ButtonStyle.GHOST}
    isExpandToFullWidth={true}
    class="!h-auto !justify-start py-3 text-left"
    onclick={(event) => openHighlight(event, item)}
  >
    <span class="flex gap-3 w-full">
      <span
        class={cn("w-1 shrink-0 rounded-full", { "bg-aps1": !color })}
        style:background-color={color}
      ></span>
      <span class="flex flex-col gap-1 min-w-0">
        <span class="text-b2 text-fgs1 line-clamp-3">{highlightText(item)}</span>
        {#if highlightPlace(item)}
          <span class="text-b3 text-fgs3">{highlightPlace(item)}</span>
        {/if}
      </span>
    </span>
  </Button>
{/snippet}

{#snippet emptyHighlights()}
  <p class="text-b2 text-fgs3">No highlights from this book yet.</p>
{/snippet}

{#if look === "banner"}
  <div class="flex flex-col w-full h-full overflow-y-auto">
    <header
      class={cn("flex items-end gap-6 px-10 pt-10 pb-8 bg-bgs2 shrink-0", {
        "m-4 mb-0": $shape.isFramed,
        "rounded-3xl": $shape.isRounded,
        "rounded-xl": $shape.isFramed && !$shape.isRounded
      })}
    >
      {@render bookCover("w-32 aspect-[2/3]")}
      <div class="flex flex-col gap-2 min-w-0 pb-1">
        <span class="text-b3 text-fgs3">Kindle book</span>
        <h2 class="text-h1 font-medium text-fgs1 line-clamp-2">{node.label}</h2>
        {#if author}<span class="text-base text-fgs2">{author}</span>{/if}
        {#if meta}<span class="text-b3 text-fgs3">{meta}</span>{/if}
        <div class="flex pt-1 -ml-2">{@render openButton()}</div>
      </div>
    </header>
    <section class="flex flex-col gap-1 px-8 py-6">
      <h3 class="text-h5 font-medium text-fgs1 px-2 pb-2">Highlights</h3>
      {#each highlights as item (item.id)}
        {@render highlightRow(item)}
      {:else}
        <div class="px-2">{@render emptyHighlights()}</div>
      {/each}
    </section>
  </div>
{:else if look === "centered"}
  <div class="flex flex-col w-full h-full items-center justify-center gap-6 px-10">
    {@render bookCover("w-44 aspect-[2/3]")}
    <div class="flex flex-col items-center gap-2 text-center max-w-xl">
      <h2 class="text-h2 font-medium text-fgs1">{node.label}</h2>
      {#if author}<span class="text-base text-fgs2">{author}</span>{/if}
      {#if meta}<span class="text-b3 text-fgs3">{meta}</span>{/if}
    </div>
    {@render openButton()}
  </div>
{:else}
  <div class="flex flex-col w-full h-full overflow-y-auto gap-6 px-10 py-8">
    <header class="flex items-center gap-4 shrink-0">
      {@render bookCover("w-12 aspect-[2/3]")}
      <div class="flex flex-col gap-0.5 min-w-0 flex-1">
        <h2 class="text-h4 font-medium text-fgs1 truncate">{node.label}</h2>
        <span class="text-b3 text-fgs3 truncate">
          {[author, meta].filter(Boolean).join(" · ")}
        </span>
      </div>
      {@render openButton()}
    </header>
    {#if highlights.length}
      <div class="grid grid-cols-2 gap-4">
        {#each highlights as item (item.id)}
          {@const color = resolveClipHighlightColor(item, $highlightStore?.highlighters, 1)}
          <article
            class={cn(
              "flex flex-col gap-3 p-4 border border-brs2 bg-bgs1 shadow-sm border-t-4",
              $shape.isRounded ? "rounded-2xl" : "rounded-lg",
              { "border-t-aps1": !color }
            )}
            style:border-top-color={color}
          >
            <p class="text-b2 text-fgs1 line-clamp-6">{highlightText(item)}</p>
            <div class="flex items-center justify-between gap-2 mt-auto">
              <span class="text-b3 text-fgs3">{highlightPlace(item)}</span>
              <Button
                icon="ph:arrow-up-right"
                style={ButtonStyle.GHOST}
                size={Size.sm}
                isSquare={true}
                tooltip="Open highlight"
                ariaLabel="Open highlight"
                onclick={(event) => openHighlight(event, item)}
              />
            </div>
          </article>
        {/each}
      </div>
    {:else}
      {@render emptyHighlights()}
    {/if}
  </div>
{/if}
