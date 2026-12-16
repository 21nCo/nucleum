<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { formatDateRelativeToToday } from "@21n/shared-utils/datetime/date-formatting";

  /**
   * One detail of a record in a right panel list: an icon, label and value
   * row (canvas), a label and value pair in a two-column list (cards), or a
   * form row with the value on the right (sheet).
   */
  let {
    label,
    value,
    icon,
    look,
    onclick = undefined
  }: {
    label: string;
    value: string | number | undefined;
    icon: string;
    look: "icon" | "pair" | "form";
    onclick?: ((event: MouseEvent) => void) | undefined;
  } = $props();

  /** Dates read relative to today, counts and text as they are. */
  const text = $derived.by(() => {
    if (value === undefined) return "—";
    if (typeof value === "number") return String(value);
    const date = new Date(value);
    return isNaN(date.getTime()) ? value : formatDateRelativeToToday(date);
  });
</script>

{#snippet rowContent()}
  {#if look === "icon"}
    <Icon {icon} size={Size.sm} class="text-fgs3" />
  {/if}
  <span
    class={cn("text-b2 text-fgs3", {
      "flex-1": look === "icon",
      "w-28 shrink-0": look === "form"
    })}
  >
    {label}
  </span>
  <span
    class={cn("text-b2 text-fgs1 truncate", {
      "font-medium": look === "icon",
      "flex-1 text-right": look === "form"
    })}
  >
    {text}
  </span>
{/snippet}

{#if look === "pair"}
  <span class="text-b2 text-fgs3 py-1">{label}</span>
  {#if onclick}
    <button
      type="button"
      class="text-b2 text-fgs1 text-left py-1 truncate hover:underline underline-offset-2"
      {onclick}
    >
      {text}
    </button>
  {:else}
    <span class="text-b2 text-fgs1 py-1 truncate">{text}</span>
  {/if}
{:else if onclick}
  <button
    type="button"
    class={cn("group flex items-center w-full gap-2.5 text-left rounded-md", {
      "h-8 px-1 -mx-1 hover:bg-bgs1/70": look === "icon",
      "h-10 px-2 -mx-2 hover:bg-bgs2": look === "form"
    })}
    {onclick}
  >
    {@render rowContent()}
  </button>
{:else}
  <div
    class={cn("flex items-center w-full gap-2.5", {
      "h-8": look === "icon",
      "h-10": look === "form"
    })}
  >
    {@render rowContent()}
  </div>
{/if}
