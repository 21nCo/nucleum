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

{#if $design === "canvas"}
  <div class="flex w-full items-center gap-2.5 h-7">
    <Icon icon="ph:clock-clockwise-light" size={Size.sm} class="text-fgs3" />
    <span class="flex-1 text-b2 text-fgs1 truncate">{item.action}</span>
    <span class="text-b3 text-fgs3">{time}</span>
  </div>
{:else if $design === "cards"}
  <div
    class="flex w-full items-center justify-between gap-3 py-2.5 border-b border-brs2 last:border-b-0"
  >
    <span class="text-b2 font-medium text-fgs1">{item.action}</span>
    <span class="text-b3 text-fgs3">{time}</span>
  </div>
{:else if $design === "sheet"}
  <div class="relative flex w-full gap-3 pl-1">
    <span class="relative flex flex-col items-center">
      <span class="mt-1.5 w-2 h-2 rounded-full bg-aps1"></span>
      <span class="flex-1 w-px bg-brs2 mt-1 -mb-4"></span>
    </span>
    <span class="flex flex-col gap-0.5 pb-1">
      <span class="text-b2 text-fgs1">{item.action}</span>
      <span class="text-b3 text-fgs3">{time}</span>
    </span>
  </div>
{:else}
  <div class="flex w-full items-center justify-between">
    <span class="text-b2">{item.action}</span>
    <span class="text-b3 text-fgs3 text-opacity-70">{time}</span>
  </div>
{/if}
