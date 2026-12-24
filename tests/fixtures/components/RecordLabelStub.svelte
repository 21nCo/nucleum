<script lang="ts">
  type LabelledRecord = { id: string; label?: string };

  /** Stands in for a record thumbnail or list and shows only the labels. */
  let { item, data = [] }: { item?: LabelledRecord; data?: LabelledRecord[] } =
    $props();
</script>

{#each item ? [item] : data as record (record.id)}
  <span>{record.label}</span>
{/each}
