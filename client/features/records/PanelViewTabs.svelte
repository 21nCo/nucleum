<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import type { ISelectItem } from "@21n/ui/elements/select/select.type";

  /**
   * The right panel's view switcher drawn as plain text tabs, or as a
   * full-width segmented control whose segments share the width evenly.
   */
  let {
    options,
    selected,
    look,
    onSelect
  }: {
    options: ISelectItem[];
    selected: string | undefined;
    look: "text" | "segmented";
    onSelect: (value: string) => void;
  } = $props();

  let tabsEl = $state<HTMLDivElement | undefined>();

  /** Moves between tabs with the arrow keys, as a tablist does. */
  function onKeydown(event: KeyboardEvent) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const index = options.findIndex((option) => String(option.value) === selected);
    const step = event.key === "ArrowRight" ? 1 : -1;
    const next = options[(index + step + options.length) % options.length];
    if (!next) return;
    event.preventDefault();
    onSelect(String(next.value));
    tabsEl
      ?.querySelector<HTMLButtonElement>(`[data-view="${String(next.value)}"]`)
      ?.focus();
  }
</script>

<div
  bind:this={tabsEl}
  role="tablist"
  aria-label="Views"
  tabindex="-1"
  onkeydown={onKeydown}
  class={cn("flex items-center min-w-0", {
    "gap-4": look === "text",
    "grid grid-flow-col auto-cols-fr w-full p-1 gap-1 bg-bgs3": look === "segmented",
    "rounded-full": look === "segmented" && $shape.isRounded,
    "rounded-lg": look === "segmented" && !$shape.isRounded
  })}
>
  {#each options as option (option.value)}
    {@const isSelected = String(option.value) === selected}
    <button
      type="button"
      role="tab"
      aria-selected={isSelected}
      tabindex={isSelected ? 0 : -1}
      data-view={String(option.value)}
      class={cn(
        "flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors min-w-0",
        look === "text" && {
          "h-8 text-b2": true,
          "text-fgs1 font-semibold": isSelected,
          "text-fgs3 hover:text-fgs1": !isSelected
        },
        look === "segmented" && {
          "h-8 px-2 text-b3": true,
          [$shape.radiusClass]: true,
          "bg-bgs1 text-fgs1 font-medium shadow-sm": isSelected,
          "text-fgs3 hover:text-fgs1": !isSelected
        }
      )}
      onclick={() => onSelect(String(option.value))}
    >
      {#if look === "segmented" && typeof option.icon === "string" && option.icon}
        <Icon icon={option.icon} size={Size.sm} isFilled={isSelected} />
      {/if}
      <span class="truncate">{option.label}</span>
    </button>
  {/each}
</div>
