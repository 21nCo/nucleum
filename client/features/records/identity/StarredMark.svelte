<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { getTitleDensity } from "@nucleum/shell/topNav/contextZone/title-density";

  let {
    isStarred = false,
    onUnstar,
    tooltip = "Starred. Remove the star"
  }: {
    isStarred?: boolean;
    /** Removes the star; starring stays in the page menu and its letter. */
    onUnstar: () => unknown;
    tooltip?: string;
  } = $props();

  /** Set in the top bar: a full-height cell, or the compact second row. */
  const density = getTitleDensity();
</script>

{#if isStarred}
  <Button
    style={ButtonStyle.GHOST}
    size={density?.() === "compact" ? Size.xs : Size.sm}
    isBoxed={density?.() !== "compact"}
    isSquare={true}
    {tooltip}
    ariaLabel={tooltip}
    testId="resource-starred"
    onclick={() => onUnstar()}
  >
    <Icon icon="ph:star-fill" size={Size.sm} class="fill-[#d99a00]" />
  </Button>
{/if}
