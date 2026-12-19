<script lang="ts">
  import type { Snippet } from "svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import ImagePreview from "@nucleum/features/memory/node/content/ImagePreview.svelte";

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
  const host = $derived.by(() => {
    try {
      return new URL(node.url).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  });
  const favicon = $derived<string | undefined>(
    metadata.faviconLink?.startsWith("http") ? metadata.faviconLink : undefined
  );
  const hostLabel = $derived(
    host.includes("gitlab") ? "Open on GitLab" : "Open on GitHub"
  );

  function openSource() {
    if (node.url) navigation.openLink(node.url);
  }
</script>

{#snippet hostMark()}
  {#if favicon}
    <ImagePreview src={favicon} class="w-4 h-4 rounded-sm shrink-0" />
  {/if}
{/snippet}

{#snippet openButton()}
  <Button
    label={hostLabel}
    icon="ph:arrow-up-right"
    style={ButtonStyle.GHOST}
    variant={ButtonVariant.PRIMARY}
    size={Size.sm}
    isBoxed={!$shape.isFramed}
    tooltip={node.url}
    onclick={openSource}
  />
{/snippet}

<div class={cn("flex flex-col w-full h-full", { "p-6": $shape.isFramed })}>
  <div
    class={cn("flex flex-col flex-1 min-h-0 overflow-hidden border-brs2 bg-bgs1", {
      "border shadow-sm": $shape.isFramed,
      "border-b": !$shape.isFramed,
      "rounded-2xl": $shape.isRounded,
      "rounded-lg": $shape.isFramed && !$shape.isRounded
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
        {@render openButton()}
      </div>
    </div>
    <div class="flex flex-col flex-1 min-h-0">{@render code()}</div>
  </div>
</div>
