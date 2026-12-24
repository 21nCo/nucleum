<script lang="ts" module>
  /** One detail of a record: a label, its value, and what a click on it opens. */
  export type DetailItem = {
    label: string;
    value: string | number | undefined;
    onclick?: ((event: MouseEvent) => void) | undefined;
  };
</script>

<script lang="ts">
  import { cn } from "@21n/ui/environment/presentation";
  import DetailRow from "@nucleum/features/records/overview/DetailRow.svelte";

  /** A record's details in a right panel card, as a two-column label and value list. */
  let {
    details,
    class: className = ""
  }: {
    details: DetailItem[];
    class?: string;
  } = $props();
</script>

<div class={cn("w-full grid grid-cols-[auto_1fr] gap-x-6", className)}>
  {#each details as detail (detail.label)}
    <DetailRow label={detail.label} value={detail.value} onclick={detail.onclick} />
  {/each}
</div>
