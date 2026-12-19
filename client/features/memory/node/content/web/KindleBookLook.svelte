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
   * A Kindle book's page: a header band with the cover, title, author and
   * dates, and the book's highlights listed below it. The boxed style draws
   * the band edge to edge with a boxed Open in Kindle cell.
   */
  let {
    node,
    clips = undefined
  }: {
    node: any;
    /**
     * The book's highlights. Passed apart from `node` because the note's
     * store fills them in after the page opens, on the same node object.
     */
    clips?: any[] | undefined;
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
      isBoxed={!$shape.isFramed}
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

  <div class="flex flex-col w-full h-full overflow-y-auto">
    <header
      class={cn("flex items-end gap-6 px-10 pt-10 pb-8 bg-bgs2 shrink-0", {
        "m-4 mb-0": $shape.isFramed,
        "border-b border-brs2": !$shape.isFramed,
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
        <div class={cn("flex", $shape.isFramed ? "pt-1 -ml-2" : "mt-1 h-10 border border-brs2 w-fit")}>
          {@render openButton()}
        </div>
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

