<script lang="ts">
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import Badge from "@21n/ui/elements/text/Badge.svelte";
  import { intersection } from "@21n/ui/actions/intersection.action";
  import { requestTypeface } from "@nucleum/shell/layers/themeLayer/font-loader";

  type FontOption = {
    label: string;
    value: string;
    badge?: string;
  };

  let {
    fontOptions = [],
    selectedValue,
    size = Size.sm,
    onSelect
  }: {
    fontOptions?: FontOption[];
    selectedValue: string;
    size?: Size.md | Size.sm;
    onSelect: (value: string) => void;
  } = $props();

  /** The popover stays open while picking, so the list keeps its own selection. */
  let pickedValue = $state<string | undefined>(undefined);
  const currentValue = $derived(pickedValue ?? selectedValue);

  function handleSelect(value: string) {
    pickedValue = value;
    onSelect?.(value);
  }
</script>

<div
  class="w-full max-h-60 overflow-y-auto bg-bgs1 border border-brs2 rounded-md"
>
  {#each fontOptions as font}
    <button
      use:intersection={{ callback: () => requestTypeface(font.value) }}
      class={cn(
        "w-full text-left px-3 py-2 flex justify-between items-center",
        {
          "bg-bgs2": font.value === currentValue,
          "hover:bg-bgs2": font.value !== currentValue,
          "text-b2": size === Size.sm,
          "font-[401]": font.value === "Space Grotesk"
        }
      )}
      style="font-family: '{font.value}', var(--fontFamily-sans-0, system-ui), sans-serif"
      onclick={() => handleSelect(font.value)}
      role="option"
      aria-selected={font.value === currentValue}
    >
      <span>{font.label}</span>
      {#if font.badge}
        <Badge text={font.badge} />
      {/if}
    </button>
  {/each}
</div>
