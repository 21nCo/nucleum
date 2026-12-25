<script lang="ts">
  type LabelledRecord = { id: string; label?: string };

  /** Stands in for a thumbnail, list or chart of records and shows only their labels, and whether it loads. */
  let {
    item,
    data = [],
    rawData = [],
    isRefreshing = false
  }: {
    item?: LabelledRecord;
    data?: LabelledRecord[];
    rawData?: { objectiveId: string; objectiveLabel?: string }[];
    isRefreshing?: boolean;
  } = $props();

  const records = $derived([
    ...(item ? [item] : data),
    ...rawData.map((x, index) => ({
      id: `${x.objectiveId}-${index}`,
      label: x.objectiveLabel
    }))
  ]);
</script>

{#if isRefreshing}<span>Loading</span>{/if}
{#each records as record (record.id)}
  <span>{record.label}</span>
{/each}
