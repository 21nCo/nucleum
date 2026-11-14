<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { tooltip } from "@21n/ui/actions/popover.action";

  let {
    isStarred = false,
    onUnstar
  }: {
    isStarred?: boolean;
    /** Removes the star; starring stays in the page menu and its letter. */
    onUnstar: () => unknown;
  } = $props();
</script>

{#if isStarred}
  <button
    type="button"
    class="inline-flex shrink-0 items-center justify-center w-7 h-7 ml-0.5 rounded-md text-[#d99a00] hover:bg-bgs3"
    aria-label="Starred. Remove the star"
    data-testid="resource-starred"
    use:tooltip={{
      text: "Starred",
      isPlainText: true,
      direction: Placement.Bottom
    }}
    onclick={() => onUnstar()}
  >
    <Icon icon="ph:star-fill" size={Size.sm} class="fill-[#d99a00]" />
  </button>
{/if}
