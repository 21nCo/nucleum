<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import HighlightBar from "@21n/ui/elements/text/HighlightBar.svelte";

  /**
   * One saved item in a banner page's list: its text over a small line such
   * as its date or place, as a full-width row that opens the item. A
   * highlight shows its colour bar beside the text.
   */
  let {
    text,
    sub = "",
    isAccented = false,
    accentColor = undefined,
    onclick
  }: {
    text: string;
    /** The small line under the text, such as a date; left out when empty. */
    sub?: string;
    /** Shows the highlight bar beside the text. */
    isAccented?: boolean;
    /** The highlight bar's colour; the accent colour when undefined. */
    accentColor?: string | undefined;
    onclick: (event: MouseEvent) => void;
  } = $props();
</script>

{#snippet lines()}
  <span class="flex flex-col gap-1 min-w-0">
    <span class="text-b2 text-fgs1 line-clamp-3">{text}</span>
    {#if sub}<span class="text-b3 text-fgs3">{sub}</span>{/if}
  </span>
{/snippet}

<Button
  style={ButtonStyle.GHOST}
  isExpandToFullWidth={true}
  class="!h-auto !justify-start py-3 text-left"
  {onclick}
>
  {#if isAccented}
    <span class="flex gap-3 w-full">
      <HighlightBar color={accentColor} />
      {@render lines()}
    </span>
  {:else}
    {@render lines()}
  {/if}
</Button>
