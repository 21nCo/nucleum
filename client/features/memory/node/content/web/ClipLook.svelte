<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import {
    elementControlShape as shape,
    cardRadiusClass
  } from "@21n/ui/environment/control-shape";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import IconActionButton from "@21n/ui/elements/button/IconActionButton.svelte";
  import HighlightBar from "@21n/ui/elements/text/HighlightBar.svelte";
  import { resolveHostname } from "@21n/shared-utils/url.utils";
  import { formatShortDate } from "@21n/shared-utils/datetime/date-formatting";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { highlightStore } from "@nucleum/features/memory/common/highlighters/highlight.store";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import {
    hideHighlightColors,
    resolveClipHighlightColor,
    resolveKindlePlace
  } from "@nucleum/features/memory/node/content/web/clip-highlight";
  import { copyTextWithToast } from "@nucleum/features/memory/node/content/web/copy-text";
  import { resolveContentPreview } from "@nucleum/features/memory/node/node.utils";
  import ImagePreview from "@nucleum/features/memory/node/content/ImagePreview.svelte";

  /**
   * A web text clip or Kindle highlight page: a card with the source on top
   * (page or book), the passage marked in its highlight colour, and a footer
   * of when or where it was saved with copy and open actions.
   */
  let { node }: { node: any } = $props();

  const isKindle = $derived(node.contentType === NodeType.KINDLE_HIGHLIGHT);
  const text = $derived(
    node.text || node.body?.text || resolveContentPreview(node) || ""
  );
  /** The highlight bar's colour; the accent colour while highlight colours are hidden. */
  const solidColor = $derived(
    $hideHighlightColors
      ? undefined
      : resolveClipHighlightColor(node, $highlightStore?.highlighters, 1)
  );
  /** The parent as the node store resolves it: a web page or a Kindle book. */
  const parent = $derived(
    node.parent && typeof node.parent === "object" && !Array.isArray(node.parent)
      ? node.parent
      : undefined
  );
  const sourceUrl = $derived<string | undefined>(node.url ?? parent?.url);
  const domain = $derived(resolveHostname(sourceUrl) ?? "");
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
  const place = $derived(resolveKindlePlace(node));
  const savedOn = $derived(formatShortDate(node.createdAt));

  /** The page or book this passage came from, as a note in the library. */
  const parentId = $derived<string | undefined>(
    parent?.id ? String(parent.id) : typeof node.parent === "string" ? node.parent : undefined
  );

  function openParent(event: MouseEvent) {
    if (parentId) navigation.resourceClickHandler(event, parentId);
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
        isKindle ? "rounded-xs shadow-sm" : "rounded-sm"
      )}
    />
  {:else}
    <span
      class={cn(
        sizeClass,
        "flex items-center justify-center shrink-0 bg-bgs3 text-fgs3",
        isKindle ? "rounded-xs" : "rounded-sm"
      )}
    >
      <Icon icon={isKindle ? "ph:book-open" : "link"} size={Size.xs} />
    </span>
  {/if}
{/snippet}

  <article
    class={cn(
      "flex flex-col w-full max-w-xl mx-8 bg-bgs1 border border-brs2 shadow-xs overflow-hidden",
      cardRadiusClass($shape)
    )}
  >
    <div class="flex border-b border-brs2">
      <Button
        style={ButtonStyle.GHOST}
        isExpandToFullWidth={true}
        isDisabled={!parentId}
        tooltip={parentId ? `Open ${sourceTitle}` : undefined}
        class="h-auto! justify-start! gap-3 px-4 py-3 min-w-0"
        onclick={openParent}
      >
        <span class="flex items-center gap-3 min-w-0 text-left">
      {@render sourceMark(isKindle ? "w-7 h-9" : "w-7 h-7")}
      <span class="flex flex-col min-w-0">
        <span class="text-b2 text-fgs1 truncate">{sourceTitle}</span>
        {#if sourceSub}
          <span class="text-b3 text-fgs3 truncate">{sourceSub}</span>
        {/if}
      </span>
    </span>
      </Button>
    </div>
    <div class="flex gap-3 px-4 py-4">
      <HighlightBar color={solidColor} />
      <p class="text-b2 leading-relaxed text-fgs1 userdata selectable">{text}</p>
    </div>
    <footer class="flex items-center justify-between gap-2 pl-4 pr-2 py-1.5 bg-bgs2">
      <span class="text-b3 text-fgs3 truncate">
        {[place, savedOn ? `Saved ${savedOn}` : ""].filter(Boolean).join(" · ")}
      </span>
      <span class="flex items-center">
        <IconActionButton icon="copy" label="Copy text" onclick={() => copyTextWithToast(text)} />
        {#if sourceUrl}
          <IconActionButton
            icon="ph:arrow-up-right"
            label="Open source"
            onclick={openSource}
            isAccent={true}
          />
        {/if}
      </span>
    </footer>
  </article>
