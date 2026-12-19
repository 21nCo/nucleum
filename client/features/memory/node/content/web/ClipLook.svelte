<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import { tooltip } from "@21n/ui/actions/popover.action";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { highlightStore } from "@nucleum/features/memory/common/highlighters/highlight.store";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import { resolveClipHighlightColor } from "@nucleum/features/memory/node/content/web/clip-highlight";
  import { resolveContentPreview } from "@nucleum/features/memory/node/node.utils";
  import ImagePreview from "@nucleum/features/memory/node/content/ImagePreview.svelte";

  /**
   * How a web text clip or Kindle highlight page draws its passage:
   * - quote: the passage as a large serif quote with a bar in its highlight
   *   colour, and its source as a chip below;
   * - context: a reading card that shows the passage highlighted between the
   *   text around it, under its source;
   * - card: a compact card with the source on top, the passage, and a footer
   *   of when or where it was saved with copy and open actions.
   */
  type ClipLookName = "quote" | "context" | "card";

  let { node, look }: { node: any; look: ClipLookName } = $props();

  const isKindle = $derived(node.contentType === NodeType.KINDLE_HIGHLIGHT);
  const text = $derived(
    node.text || node.body?.text || resolveContentPreview(node) || ""
  );
  const color = $derived(
    resolveClipHighlightColor(node, $highlightStore?.highlighters)
  );
  const solidColor = $derived(
    resolveClipHighlightColor(node, $highlightStore?.highlighters, 1)
  );
  /** The parent as the node store resolves it: a web page or a Kindle book. */
  const parent = $derived(
    node.parent && typeof node.parent === "object" && !Array.isArray(node.parent)
      ? node.parent
      : undefined
  );
  const sourceUrl = $derived<string | undefined>(node.url ?? parent?.url);
  const domain = $derived.by(() => {
    try {
      return sourceUrl ? new URL(sourceUrl).hostname.replace(/^www\./, "") : "";
    } catch {
      return "";
    }
  });
  const sourceTitle = $derived<string>(
    parent?.label || parent?.metadata?.ogTitle || node.label || domain || "Source"
  );
  /** A Kindle book's author, or a web clip's domain. */
  const sourceSub = $derived<string>(
    isKindle ? (parent?.body?.author ?? "") : domain
  );
  const sourceImage = $derived<string | undefined>(
    isKindle ? parent?.body?.imageUrl : parent?.metadata?.favicon
  );
  /** Where a Kindle passage sits in its book. */
  const place = $derived(
    [
      node.body?.page ? `Page ${node.body.page}` : "",
      node.body?.location ? `Location ${node.body.location}` : ""
    ]
      .filter(Boolean)
      .join(" · ")
  );
  const savedOn = $derived(
    node.createdAt
      ? new Date(node.createdAt).toLocaleDateString(undefined, {
          day: "numeric",
          month: "short",
          year: "numeric"
        })
      : ""
  );

  async function copyText() {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    toasts.success("Text copied to clipboard");
  }

  function openSource() {
    if (sourceUrl) navigation.openLink(sourceUrl);
  }
</script>

{#snippet sourceMark(sizeClass: string)}
  {#if sourceImage}
    <ImagePreview
      src={sourceImage}
      class={cn(
        sizeClass,
        "shrink-0 object-cover",
        isKindle ? "rounded-sm shadow" : "rounded"
      )}
    />
  {:else}
    <span
      class={cn(
        sizeClass,
        "flex items-center justify-center shrink-0 bg-bgs3 text-fgs3",
        isKindle ? "rounded-sm" : "rounded"
      )}
    >
      <Icon icon={isKindle ? "ph:book-open" : "link"} size={Size.xs} />
    </span>
  {/if}
{/snippet}

{#snippet iconAction(icon: string, label: string, onclick: () => void)}
  <button
    type="button"
    aria-label={label}
    class={cn(
      "flex items-center justify-center w-8 h-8 text-fgs3 hover:text-fgs1 hover:bg-bgs3-striped",
      $shape.isRounded ? "rounded-full" : "rounded-md"
    )}
    {onclick}
    use:tooltip={{ text: label, delay: 300 }}
  >
    <Icon {icon} size={Size.sm} />
  </button>
{/snippet}

{#if look === "quote"}
  <figure class="flex flex-col gap-6 w-full max-w-2xl px-10">
    <blockquote
      class={cn(
        "pl-6 border-l-4 font-serif text-[1.375rem] leading-relaxed text-fgs1 userdata selectable",
        { "border-aps1": !solidColor }
      )}
      style:border-color={solidColor}
    >
      {text}
    </blockquote>
    <figcaption class="flex items-center justify-between gap-3 pl-7">
      <button
        type="button"
        class={cn(
          "flex items-center gap-3 min-w-0 pr-3 py-1.5 pl-1.5 border border-brs2 hover:bg-bgs2-striped text-left",
          $shape.isRounded ? "rounded-full" : "rounded-lg"
        )}
        onclick={openSource}
        disabled={!sourceUrl}
      >
        {@render sourceMark(isKindle ? "w-6 h-8" : "w-6 h-6")}
        <span class="flex flex-col min-w-0">
          <span class="text-b3 text-fgs1 truncate">{sourceTitle}</span>
          {#if sourceSub || place}
            <span class="text-b4 text-fgs3 truncate">
              {[sourceSub, place].filter(Boolean).join(" · ")}
            </span>
          {/if}
        </span>
      </button>
      {@render iconAction("copy", "Copy text", copyText)}
    </figcaption>
  </figure>
{:else if look === "context"}
  <article
    class={cn(
      "flex flex-col gap-4 w-full max-w-2xl mx-8 p-8 bg-bgs1 border border-brs2 shadow-sm",
      $shape.isRounded ? "rounded-3xl" : "rounded-xl"
    )}
  >
    <header class="flex items-center gap-2 text-b3 text-fgs3 min-w-0">
      {@render sourceMark("w-4 h-4")}
      <span class="truncate text-fgs2">{sourceTitle}</span>
      {#if sourceSub}<span>·</span><span class="truncate">{sourceSub}</span>{/if}
      {#if place}<span>·</span><span class="shrink-0">{place}</span>{/if}
    </header>
    <p class="text-b1 leading-relaxed text-fgs1 userdata selectable">
      {#if node.body?.pre}
        <span class="text-fgs3">…{node.body.pre} </span>
      {/if}
      <mark
        class={cn("rounded-sm px-0.5 text-fgs1", color ? "bg-transparent" : "bg-aps2")}
        style:background-color={color}>{text}</mark
      >
      {#if node.body?.post}
        <span class="text-fgs3"> {node.body.post}…</span>
      {/if}
    </p>
    {#if node.body?.note}
      <p class="pl-3 border-l-2 border-brs3 text-b2 text-fgs2">{node.body.note}</p>
    {/if}
  </article>
{:else}
  <article
    class={cn(
      "flex flex-col w-full max-w-xl mx-8 bg-bgs1 border border-brs2 shadow-sm overflow-hidden",
      $shape.isRounded ? "rounded-2xl" : "rounded-lg"
    )}
  >
    <header class="flex items-center gap-3 px-4 py-3 border-b border-brs2 min-w-0">
      {@render sourceMark(isKindle ? "w-7 h-9" : "w-7 h-7")}
      <span class="flex flex-col min-w-0">
        <span class="text-b2 text-fgs1 truncate">{sourceTitle}</span>
        {#if sourceSub}
          <span class="text-b3 text-fgs3 truncate">{sourceSub}</span>
        {/if}
      </span>
    </header>
    <div class="flex gap-3 px-4 py-4">
      <span
        class={cn("w-1 shrink-0 rounded-full", { "bg-aps1": !solidColor })}
        style:background-color={solidColor}
      ></span>
      <p class="text-b2 leading-relaxed text-fgs1 userdata selectable">{text}</p>
    </div>
    <footer class="flex items-center justify-between gap-2 pl-4 pr-2 py-1.5 bg-bgs2">
      <span class="text-b3 text-fgs3 truncate">
        {[place, savedOn ? `Saved ${savedOn}` : ""].filter(Boolean).join(" · ")}
      </span>
      <span class="flex items-center">
        {@render iconAction("copy", "Copy text", copyText)}
        {#if sourceUrl}
          {@render iconAction("ph:arrow-up-right", "Open source", openSource)}
        {/if}
      </span>
    </footer>
  </article>
{/if}
