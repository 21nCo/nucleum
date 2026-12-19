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
   * How a gist or snippet page frames its code:
   * - window: the code in a card under a header bar with the file's title,
   *   its host and an Open button;
   * - intro: the title and description as a heading above the code card;
   * - dark: the code card inside a dark stage, with the title and host above
   *   it in light text.
   */
  type GistLookName = "window" | "intro" | "dark";

  let {
    node,
    look,
    code
  }: {
    node: any;
    look: GistLookName;
    /** Today's gist body: the embedded gist or the fetched snippet. */
    code: Snippet;
  } = $props();

  const metadata = $derived((node.metadata ?? {}) as Record<string, any>);
  const title = $derived<string>(
    (metadata.ogTitle || node.label || "Snippet").replace(/ · (GitHub|Snippets · GitLab)$/, "")
  );
  const description = $derived<string>(node.body?.description ?? "");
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
    tooltip={node.url}
    onclick={openSource}
  />
{/snippet}

{#snippet codeCard(className: string)}
  <div
    class={cn(
      "flex flex-col min-h-0 overflow-hidden border border-brs2 bg-bgs1",
      $shape.isRounded ? "rounded-2xl" : "rounded-lg",
      className
    )}
  >
    {@render code()}
  </div>
{/snippet}

{#if look === "window"}
  <div class="flex flex-col w-full h-full p-6">
    <div
      class={cn(
        "flex flex-col flex-1 min-h-0 overflow-hidden border border-brs2 bg-bgs1 shadow-sm",
        $shape.isRounded ? "rounded-2xl" : "rounded-lg"
      )}
    >
      <div
        class="flex items-center justify-between gap-3 pl-4 pr-2 h-12 shrink-0 border-b border-brs2 bg-bgs2"
      >
        <span class="flex items-center gap-2 min-w-0">
          {@render hostMark()}
          <span class="text-b2 text-fgs1 truncate">{title}</span>
          <span class="text-b3 text-fgs3 shrink-0">{host}</span>
        </span>
        {@render openButton()}
      </div>
      <div class="flex flex-col flex-1 min-h-0">{@render code()}</div>
    </div>
  </div>
{:else if look === "intro"}
  <div class="flex flex-col w-full h-full gap-5 px-10 pt-10 pb-6">
    <div class="flex flex-col gap-2 shrink-0">
      <span class="flex items-center gap-2 text-b3 text-fgs3">
        {@render hostMark()}
        {host}
      </span>
      <h2 class="text-h3 font-medium text-fgs1">{title}</h2>
      {#if description}
        <p class="text-b2 text-fgs2">{description}</p>
      {/if}
      <div class="flex pt-1 -ml-2">{@render openButton()}</div>
    </div>
    {@render codeCard("flex-1 shadow-sm")}
  </div>
{:else}
  <div class="flex w-full h-full p-4">
    <div
      class={cn(
        "flex flex-col flex-1 min-w-0 gap-4 p-6 bg-fgs1 overflow-hidden",
        $shape.isRounded ? "rounded-3xl" : "rounded-xl"
      )}
    >
      <div class="flex items-center justify-between gap-3 shrink-0">
        <span class="flex flex-col min-w-0">
          <span class="text-b2 text-bgs1 truncate">{title}</span>
          <span class="text-b3 text-bgs4">{host}</span>
        </span>
        <Button
          label={hostLabel}
          icon="ph:arrow-up-right"
          size={Size.sm}
          isPreventMinWidth={true}
          tooltip={node.url}
          onclick={openSource}
        />
      </div>
      {@render codeCard("flex-1")}
    </div>
  </div>
{/if}
