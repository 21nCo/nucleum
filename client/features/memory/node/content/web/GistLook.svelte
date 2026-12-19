<script lang="ts">
  import type { Snippet } from "svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import {
    elementControlShape as shape,
    cardRadiusClass
  } from "@21n/ui/environment/control-shape";
  import { resolveHostname } from "@21n/shared-utils/url.utils";
  import ImagePreview from "@nucleum/features/memory/node/content/ImagePreview.svelte";
  import OpenLinkButton from "@nucleum/features/memory/node/content/web/OpenLinkButton.svelte";

  /**
   * A gist or snippet page: the code in a card under a header bar with the
   * file's title, its host and an Open button. The boxed style draws the card
   * with square corners and the button as a boxed cell.
   */
  let {
    node,
    code
  }: {
    node: any;
    /** Today's gist body: the embedded gist or the fetched snippet. */
    code: Snippet;
  } = $props();

  const metadata = $derived((node.metadata ?? {}) as Record<string, any>);
  const title = $derived<string>(
    (metadata.ogTitle || node.label || "Snippet").replace(/ · (GitHub|Snippets · GitLab)$/, "")
  );
  const host = $derived(resolveHostname(node.url) ?? "");
  const favicon = $derived<string | undefined>(
    metadata.faviconLink?.startsWith("http") ? metadata.faviconLink : undefined
  );
  const hostLabel = $derived(
    host.includes("gitlab") ? "Open on GitLab" : "Open on GitHub"
  );
</script>

{#snippet hostMark()}
  {#if favicon}
    <ImagePreview src={favicon} class="w-4 h-4 rounded-sm shrink-0" />
  {/if}
{/snippet}

<div class={cn("flex flex-col w-full h-full", { "p-6": $shape.isFramed })}>
  <div
    class={cn("flex flex-col flex-1 min-h-0 overflow-hidden border-brs2 bg-bgs1", {
      "border shadow-sm": $shape.isFramed,
      "border-b": !$shape.isFramed,
      [cardRadiusClass($shape)]: $shape.isFramed
    })}
  >
    <div
      class={cn(
        "flex items-center justify-between gap-3 pl-4 h-12 shrink-0 border-b border-brs2 bg-bgs2",
        $shape.isFramed ? "pr-2" : "pr-0"
      )}
    >
      <span class="flex items-center gap-2 min-w-0">
        {@render hostMark()}
        <span class="text-b2 text-fgs1 truncate">{title}</span>
        <span class="text-b3 text-fgs3 shrink-0">{host}</span>
      </span>
      <div class={cn("flex h-full items-center", { "border-l border-brs2": !$shape.isFramed })}>
        <OpenLinkButton url={node.url} label={hostLabel} isShownWithoutUrl={true} />
      </div>
    </div>
    <div class="flex flex-col flex-1 min-h-0">{@render code()}</div>
  </div>
</div>
