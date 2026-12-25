<script lang="ts">
  type LabelledRecord = { id: string; label?: string };

  /** Stands in for a thumbnail, list or chart of records and shows only their labels. */
  let {
    item,
    data = [],
    rawData = []
  }: {
    item?: LabelledRecord;
    data?: LabelledRecord[];
    rawData?: { objectiveId: string; objectiveLabel?: string }[];
  } = $props();

  const records = $derived([
    ...(item ? [item] : data),
    ...rawData.map((x, index) => ({
      id: `${x.objectiveId}-${index}`,
      label: x.objectiveLabel
    }))
  ]);
</script>

{#each records as record (record.id)}
  <span>{record.label}</span>
{/each}
