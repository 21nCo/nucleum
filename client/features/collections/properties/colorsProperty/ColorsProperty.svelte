<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { fromAction } from "svelte/attachments";
  import { tooltip } from "@21n/ui/actions/popover.action";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import { rgbToHex } from "@21n/ui/environment/colors";
  import { copyToClipboard } from "@21n/shared-utils/clipboard";

  let { colors = [] }: { colors?: string[] | undefined } = $props();
</script>

<div class="flex flex-wrap gap-2 w-full items-start">
  {#if colors && colors.length > 0}
    {#each colors as color}
      {@const hex = rgbToHex(color)}
      <UnstyledButton
        class="w-8 h-8 border border-brs2 rounded-md"
        style={`background-color: ${color}`}
        aria-label={`Copy ${hex}`}
        {@attach fromAction(tooltip, () => ({
          text: hex
        }))}
        onclick={() => {
          copyToClipboard(hex);
          toasts.success(`Copied ${hex} to clipboard!`);
        }}
      ></UnstyledButton>
    {/each}
  {:else}
    NA
  {/if}
</div>
