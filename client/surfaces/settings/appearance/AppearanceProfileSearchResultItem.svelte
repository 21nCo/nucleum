<script lang="ts">
  import Badge from "@21n/ui/elements/text/Badge.svelte";
  import type { AppearanceProfile } from "@nucleum/shared-state/appearance/appearance-profiles";

  type AppearanceProfileSearchItem = AppearanceProfile & {
    label: string;
    isApplied?: boolean;
  };

  let { item }: { item: AppearanceProfileSearchItem } = $props();
</script>

<div
  class="flex items-center justify-between gap-3 w-full min-w-0"
  data-testid="appearance-profile-command-result"
  data-applied={item.isApplied ? "true" : "false"}
>
  <span class="text-left truncate min-w-0 flex-1">{item.label}</span>
  {#if item.isApplied}
    <Badge text="Applied" />
  {/if}
</div>
