<script lang="ts">
  import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
  import { formatDatetime } from "@21n/shared-utils/datetime/date-formatting";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { useRightPanelDesign } from "@nucleum/features/records/right-panel-design.svelte";

  let { item }: { item: { action: string; timestamp: Date } } = $props();

  /** The right panel design this entry follows, inside a right panel. */
  const design = useRightPanelDesign();
  const time = $derived(formatDatetime($userPreferences, item.timestamp));
</script>

{#if $design === "cards"}
  <div
    class="flex w-full items-center justify-between gap-3 py-2.5 border-b border-brs2 last:border-b-0"
  >
    <span class="text-b2 font-medium text-fgs1">{item.action}</span>
    <span class="text-b3 text-fgs3">{time}</span>
  </div>
{:else}
  <div class="flex w-full items-center justify-between">
    <span class="text-b2">{item.action}</span>
    <span class="text-b3 text-fgs3 text-opacity-70">{time}</span>
  </div>
{/if}
