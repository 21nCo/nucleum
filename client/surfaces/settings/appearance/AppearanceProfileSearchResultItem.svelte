<script lang="ts">
  import Badge from "@21n/ui/elements/text/Badge.svelte";
  import TextWithHoverTooltip from "@21n/ui/elements/text/TextWithHoverTooltip.svelte";
  import {
    appearanceProfiles,
    type AppearanceProfile
  } from "@nucleum/shared-state/appearance/appearance-profiles";

  let { item }: { item: AppearanceProfile & { label: string } } = $props();

  const isApplied = $derived($appearanceProfiles.applied?.id === item.id);
</script>

<div
  class="flex items-center justify-between gap-3 w-full min-w-0"
  data-testid="appearance-profile-command-result"
  data-command-profile-id={item.id}
  data-applied={isApplied}
>
  <TextWithHoverTooltip
    text={item.label}
    class="text-left truncate min-w-0 flex-1"
  />
  {#if isApplied}
    <Badge text="Applied" />
  {/if}
</div>
