<script lang="ts">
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
