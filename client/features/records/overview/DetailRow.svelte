<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import { formatDateRelativeToToday } from "@21n/shared-utils/datetime/date-formatting";

  /**
   * One detail of a record in a right panel card: a label and value pair in a
   * two-column list. A detail with an action draws its value as a link.
   */
  let {
    label,
    value,
    onclick = undefined
  }: {
    label: string;
    value: string | number | undefined;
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

<span class="text-b2 text-fgs3 py-1">{label}</span>
{#if onclick}
  <Button
    style={ButtonStyle.PLAIN}
    isPreventMinWidth={true}
    class="!justify-start min-w-0 py-1 !text-b2 text-fgs1"
    {onclick}
  >
    <span class="truncate text-left">{text}</span>
  </Button>
{:else}
  <span class="text-b2 text-fgs1 py-1 truncate">{text}</span>
{/if}
