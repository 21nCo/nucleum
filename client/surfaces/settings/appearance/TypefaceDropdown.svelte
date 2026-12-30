<script lang="ts">
  import { onMount, tick } from "svelte";
  import { intersection } from "@21n/ui/actions/intersection.action";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import Badge from "@21n/ui/elements/text/Badge.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { DEFAULT_TYPEFACE } from "@nucleum/shared-state/appearance/appearance-mode";
  import { requestTypeface } from "@nucleum/shell/layers/themeLayer/font-loader";
  import {
    featuredTypefaces,
    quoteTypeface
  } from "@nucleum/shared-state/appearance/typeface";
  import {
    deviceFontFamilies,
    resolveWebDeviceFontSource,
    showDeviceFonts
  } from "./device-fonts";

  let {
    selectedValue,
    pendingValue,
    size = Size.sm,
    onSelect,
    onClose
  }: {
    selectedValue: () => string;
    pendingValue: () => string | undefined;
    size?: Size.md | Size.sm;
    onSelect: (value: string) => Promise<void>;
    onClose: () => void;
  } = $props();

  const source = resolveWebDeviceFontSource(
    typeof window === "undefined" ? undefined : window
  );
  let panel: HTMLDivElement;
  let isLoading = $state(false);
  let couldNotLoad = $state(false);
  const currentValue = $derived(selectedValue().toLowerCase());
  const pendingFamily = $derived(pendingValue()?.toLowerCase());

  onMount(() => panel.focus({ preventScroll: true }));

  /** Requests a featured preview when its row becomes visible. */
  function loadFeaturedPreview(node: HTMLElement, family: string | undefined) {
    if (!family) return;
    if (typeof IntersectionObserver === "undefined") {
      requestTypeface(family);
      return;
    }
    return intersection(node, { callback: () => requestTypeface(family) });
  }

  /**
   * Keeps the click and the focus inside the popover while the picked row is
   * loading, and gives the focus back to the row once the pick is confirmed.
   */
  async function pickTypeface(event: MouseEvent, font: string) {
    event.stopPropagation();
    const row = event.currentTarget as HTMLElement;
    const picked = onSelect(font);
    if (pendingFamily === font.toLowerCase()) panel.focus({ preventScroll: true });
    await picked;
    await tick();
    if (document.activeElement === panel && currentValue === font.toLowerCase()) {
      row.focus({ preventScroll: true });
    }
  }

  /** Keeps the permission click inside the popover as its button enters loading. */
  async function loadDeviceFonts(event: MouseEvent) {
    event.stopPropagation();
    if (!source || isLoading) return;
    isLoading = true;
    couldNotLoad = false;
    try {
      await showDeviceFonts(source);
      if (panel.isConnected) panel.focus({ preventScroll: true });
    } catch {
      couldNotLoad = true;
    } finally {
      isLoading = false;
    }
  }
</script>

{#snippet fontList(fonts: readonly string[], isDevice = false)}
  <ul
    class="min-h-0 overflow-y-auto py-1"
    class:ph-no-capture={isDevice}
    class:ph-mask={isDevice}
  >
    {#each fonts as font (font)}
      {@const selected = font.toLowerCase() === currentValue}
      {@const pending = !selected && font.toLowerCase() === pendingFamily}
      <li>
        <Button
          {size}
          style={ButtonStyle.GHOST}
          justifyContent="between"
          isExpandToFullWidth
          isLoading={pending}
          ariaLabel={selected ? `${font}, selected` : pending ? font : undefined}
          onclick={(event) => pickTypeface(event, font)}
        >
          <span
            use:loadFeaturedPreview={isDevice ? undefined : font}
            class={cn("min-w-0 truncate text-left", {
              "font-[401]": font === "Space Grotesk"
            })}
            data-device-typeface-preview={isDevice ? "" : undefined}
            style:font-family={quoteTypeface(font)}
          >
            {font}
          </span>
          {#if font === DEFAULT_TYPEFACE || selected}
            <div class="flex shrink-0 items-center gap-1">
              {#if font === DEFAULT_TYPEFACE}
                <Badge text="Default" />
              {/if}
              {#if selected}
                <Icon icon="check" size={Size.sm} />
              {/if}
            </div>
          {/if}
        </Button>
      </li>
    {/each}
  </ul>
{/snippet}

<div
  bind:this={panel}
  role="dialog"
  aria-label="Font choices"
  tabindex="-1"
  class="flex h-60 max-h-60 w-full flex-col overflow-hidden rounded-md border border-brs2 bg-bgs1"
  onkeydown={(event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    onClose();
  }}
>
  <section class="flex min-h-0 flex-1 flex-col" aria-label="Featured">
    <h3 class="px-3 pt-2 text-b3 font-medium text-fgs2">Featured</h3>
    {@render fontList(featuredTypefaces)}
  </section>
  {#if source}
    <section
      class={cn(
        "flex min-h-0 flex-col border-t border-brs2",
        $deviceFontFamilies?.length ? "flex-1" : "shrink-0"
      )}
      aria-label="On this device"
    >
      <h3 class="px-3 pt-2 text-b3 font-medium text-fgs2">On this device</h3>
      {#if $deviceFontFamilies?.length}
        {@render fontList($deviceFontFamilies, true)}
      {:else if $deviceFontFamilies}
        <p class="px-3 py-2 text-b3 text-fgs2">No additional fonts found.</p>
      {:else}
        <div class="px-3 py-2">
          <Button
            {size}
            style={ButtonStyle.OUTLINED}
            label="Show fonts on this device"
            {isLoading}
            onclick={loadDeviceFonts}
          />
          {#if couldNotLoad}
            <p role="status" class="mt-1 text-b3 text-fgs2">
              Could not access device fonts. Check your browser permissions and try again.
            </p>
          {/if}
        </div>
      {/if}
    </section>
  {/if}
</div>
