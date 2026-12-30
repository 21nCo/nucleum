<script lang="ts">
  let { items, value = $bindable() } = $props();
</script>

{#each items as item (item.value)}
  <button onclick={() => (value = item.value)}>
    {item.label}
    {item.badge ?? ""}
  </button>
{/each}
