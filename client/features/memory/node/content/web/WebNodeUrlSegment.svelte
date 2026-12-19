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
   * - field: the framed styles' bordered field, the link with copy and open
   *   icons inside it.
   */
  type UrlLook = "row" | "field";

  let { url, look = "row" }: { url: string; look?: UrlLook } = $props();
  let copyLabel = $state("Copy link");
  let copyTimeoutId: ReturnType<typeof setTimeout> | null = null;

  /** The link without its query string or fragment. */
  const shownUrl = $derived(url?.split("?")?.[0]?.split("#")?.[0] ?? "");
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

{#if look === "field"}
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
