<script lang="ts">
  import { onMount } from "svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import Badge from "@21n/ui/elements/text/Badge.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { DEFAULT_TYPEFACE } from "@nucleum/shared-state/appearance/appearance-mode";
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
    size = Size.sm,
    onSelect,
    onClose
  }: {
    selectedValue: string;
    size?: Size.md | Size.sm;
    onSelect: (value: string) => void;
    onClose: () => void;
  } = $props();

  const source = resolveWebDeviceFontSource(
    typeof window === "undefined" ? undefined : window
  );
  let panel: HTMLDivElement;
  let pickedValue = $state<string>();
  let isLoading = $state(false);
  let couldNotLoad = $state(false);
  const currentValue = $derived((pickedValue ?? selectedValue).toLowerCase());

  onMount(() => panel.focus({ preventScroll: true }));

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

{#snippet fontList(fonts: readonly string[])}
  <ul class="min-h-0 overflow-y-auto py-1">
    {#each fonts as font (font)}
      {@const selected = font.toLowerCase() === currentValue}
      <li>
        <Button
          {size}
          style={ButtonStyle.GHOST}
          class={cn("justify-between px-3", { "bg-bgs2": selected })}
          isExpandToFullWidth
          ariaLabel={selected ? `${font}, selected` : undefined}
          onclick={() => {
            pickedValue = font;
            onSelect(font);
          }}
        >
          <span
            class={cn("min-w-0 truncate text-left", {
              "font-[401]": font === "Space Grotesk"
            })}
            style:font-family={quoteTypeface(font)}
          >
            {font}
          </span>
          {#if font === DEFAULT_TYPEFACE}
            <Badge text="Default" />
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
  class="flex h-60 max-h-[60dvh] w-full flex-col overflow-hidden rounded-md border border-brs2 bg-bgs1"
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
        {@render fontList($deviceFontFamilies)}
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
