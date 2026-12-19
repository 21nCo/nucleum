<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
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

{#snippet iconAction(
  icon: string,
  label: string,
  onclick: () => void,
  isExternal = false
)}
  <Button
    {icon}
    style={ButtonStyle.GHOST}
    variant={isExternal ? ButtonVariant.PRIMARY : ButtonVariant.SECONDARY}
    size={Size.sm}
    isSquare={true}
    tooltip={label}
    ariaLabel={label}
    {onclick}
  />
{/snippet}

{#snippet urlText()}
  <span class="truncate">{shownUrl}</span>
{/snippet}

{#if look === "field"}
  <div
    class={cn(
      "flex items-center w-full h-10 pl-1 pr-1 gap-1 border border-brs2",
      $shape.isRounded ? "rounded-full" : "rounded-md"
    )}
  >
    <Button
      icon="link"
      style={ButtonStyle.GHOST}
      size={Size.sm}
      variant={ButtonVariant.PRIMARY}
      tooltip="Open link"
      class="flex-1 min-w-0 !justify-start"
      onclick={openLink}
      children={urlText}
    />
    {@render iconAction(isCopied ? "check" : "copy", copyLabel, copyLink)}
    {@render iconAction("ph:arrow-up-right", "Open link", openLink, true)}
  </div>
{:else}
  <div
    class="flex items-stretch h-10 max-w-full w-full border-b cw:border-y border-brs2 divide-x divide-brs2 cw:mb-10"
  >
    <Button
      style={ButtonStyle.GHOST}
      isBoxed={true}
      variant={ButtonVariant.PRIMARY}
      tooltip="Open link"
      class="flex-1 min-w-0 !justify-start"
      onclick={openLink}
      children={urlText}
    />
    <Button
      label={copyLabel}
      style={ButtonStyle.GHOST}
      isBoxed={true}
      onclick={copyLink}
    />
  </div>
{/if}
