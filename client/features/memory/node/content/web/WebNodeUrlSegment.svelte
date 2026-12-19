<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { tooltip } from "@21n/ui/actions/popover.action";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";

  /**
   * How the link row draws:
   * - row: the boxed style's row, the link and Copy link between dividers;
   * - card: a rounded card with the site's domain over the path, an Open
   *   button and a copy icon;
   * - field: the link in a filled field with open and copy icons inside it;
   * - pills: the domain as a line of text over a Visit site pill and a Copy
   *   link pill.
   */
  type UrlLook = "row" | "card" | "field" | "pills";

  let { url, look = "row" }: { url: string; look?: UrlLook } = $props();
  let copyLabel = $state("Copy link");
  let copyTimeoutId: ReturnType<typeof setTimeout> | null = null;

  /** The link without its query string or fragment. */
  const shownUrl = $derived(url?.split("?")?.[0]?.split("#")?.[0] ?? "");
  const parsed = $derived.by(() => {
    try {
      const value = new URL(shownUrl);
      return {
        domain: value.hostname.replace(/^www\./, ""),
        path: `${value.pathname}`.replace(/\/$/, "")
      };
    } catch {
      return { domain: shownUrl, path: "" };
    }
  });
  const isCopied = $derived(copyLabel !== "Copy link");

  function openLink() {
    if (!url) return;
    navigation.openLink(url);
  }

  function copyLink() {
    if (!url) return;
    navigator.clipboard.writeText(url);
    copyLabel = "Copied!";
    if (copyTimeoutId !== null) {
      clearTimeout(copyTimeoutId);
    }
    copyTimeoutId = setTimeout(() => {
      copyLabel = "Copy link";
      copyTimeoutId = null;
    }, 1000);
  }
</script>

{#snippet iconAction(icon: string, label: string, onclick: () => void)}
  <button
    type="button"
    aria-label={label}
    class={cn(
      "flex items-center justify-center w-8 h-8 shrink-0 text-fgs3 hover:text-fgs1 hover:bg-bgs3-striped",
      $shape.isRounded ? "rounded-full" : "rounded-md"
    )}
    {onclick}
    use:tooltip={{ text: label, delay: 300 }}
  >
    <Icon {icon} size={Size.sm} />
  </button>
{/snippet}

{#if look === "card"}
  <div
    class={cn(
      "flex items-center gap-3 w-full p-3 border border-brs2 bg-bgs1",
      $shape.isRounded ? "rounded-2xl" : "rounded-lg"
    )}
  >
    <span
      class={cn(
        "flex items-center justify-center w-9 h-9 shrink-0 bg-bgs3 text-fgs2",
        $shape.isRounded ? "rounded-full" : "rounded-md"
      )}
    >
      <Icon icon="link" size={Size.sm} />
    </span>
    <span class="flex flex-col min-w-0 flex-1">
      <span class="text-b2 text-fgs1 truncate">{parsed.domain}</span>
      {#if parsed.path}
        <span class="text-b3 text-fgs3 truncate">{parsed.path}</span>
      {/if}
    </span>
    {@render iconAction(isCopied ? "check" : "copy", copyLabel, copyLink)}
    <button
      type="button"
      class={cn(
        "flex items-center gap-1 h-8 px-3 shrink-0 text-b3 bg-fgs1 text-bgs1 hover:opacity-90",
        $shape.isRounded ? "rounded-full" : "rounded-md"
      )}
      onclick={openLink}
    >
      Open
      <Icon icon="ph:arrow-up-right" size={Size.xs} class="stroke-bgs1 text-bgs1" />
    </button>
  </div>
{:else if look === "field"}
  <div
    class={cn(
      "flex items-center w-full h-10 pl-1 pr-1 gap-1 border border-brs2 text-b2",
      $shape.isRounded ? "rounded-full" : "rounded-md"
    )}
  >
    <button
      type="button"
      class={cn(
        "flex flex-1 min-w-0 items-center gap-2 h-8 px-2 text-left text-fgs2 hover:text-fgs1 hover:bg-bgs3-striped",
        $shape.isRounded ? "rounded-full" : "rounded"
      )}
      title="Open link"
      onclick={openLink}
    >
      <Icon icon="link" size={Size.sm} class="stroke-fgs3 shrink-0" />
      <span class="truncate">{shownUrl}</span>
    </button>
    {@render iconAction(isCopied ? "check" : "copy", copyLabel, copyLink)}
    {@render iconAction("ph:arrow-up-right", "Open link", openLink)}
  </div>
{:else if look === "pills"}
  <div class="flex flex-col gap-2 w-full">
    <button
      type="button"
      class="flex items-center gap-1.5 min-w-0 text-b2 text-fgs3 hover:text-fgs1 w-fit max-w-full"
      title="Open link"
      onclick={openLink}
    >
      <Icon icon="link" size={Size.xs} class="shrink-0" />
      <span class="truncate">{parsed.domain}{parsed.path}</span>
    </button>
    <div class="flex items-center gap-2">
      <button
        type="button"
        class={cn(
          "flex items-center gap-1 h-8 px-4 text-b3 bg-bgs3 text-fgs1 hover:bg-bgs3-striped",
          $shape.isRounded ? "rounded-full" : "rounded-md"
        )}
        onclick={openLink}
      >
        Visit site
        <Icon icon="ph:arrow-up-right" size={Size.xs} />
      </button>
      <button
        type="button"
        class={cn(
          "flex items-center gap-1 h-8 px-4 text-b3 text-fgs2 border border-brs2 hover:text-fgs1 hover:bg-bgs2-striped",
          $shape.isRounded ? "rounded-full" : "rounded-md"
        )}
        onclick={copyLink}
      >
        <Icon icon={isCopied ? "check" : "copy"} size={Size.xs} />
        {copyLabel}
      </button>
    </div>
  </div>
{:else}
  <div
    class="flex items-stretch h-10 max-w-full w-full border-b cw:border-y border-brs2 text-fgs3 text-b2 truncate cw:mb-10"
  >
    <button
      class="flex items-center border-r border-brs2 px-3 hover:bg-aps2-striped hover:text-aps1 truncate min-w-0 flex-1"
      title="Open link"
      onclick={openLink}
    >
      <span class="truncate">
        {shownUrl}
      </span>
    </button>
    <button
      class="flex items-center px-3 hover:bg-bgs2-striped"
      onclick={copyLink}
    >
      {copyLabel}
    </button>
  </div>
{/if}
