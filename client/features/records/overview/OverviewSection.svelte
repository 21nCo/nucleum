<svelte:options runes={true} />

<script lang="ts">
  import type { Snippet } from "svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import { Size } from "@21n/ui/elements/size.enum";

  let {
    title,
    actionLabel = undefined,
    actionTestId = undefined,
    onAction = undefined,
    testId = undefined,
    children
  }: {
    title: string;
    /** Opens the full panel behind this section, such as "See all 9". */
    actionLabel?: string;
    actionTestId?: string;
    onAction?: () => void;
    testId?: string;
    children: Snippet;
  } = $props();
</script>

<section class="flex flex-col gap-2 w-full" data-testid={testId}>
  <div class="flex items-center justify-between gap-2 min-h-7">
    <Text content={title} style={TextStyle.SECTION_HEADING_SMALL} />
    {#if actionLabel && onAction}
      <Button
        label={actionLabel}
        size={Size.sm}
        style={ButtonStyle.PLAIN}
        testId={actionTestId}
        onclick={() => onAction?.()}
      />
    {/if}
  </div>
  {@render children()}
</section>
