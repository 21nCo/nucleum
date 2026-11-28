<svelte:options runes={true} />

<script lang="ts">
  import type { Snippet } from "svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import Badge from "@21n/ui/elements/text/Badge.svelte";

  let {
    title,
    count = undefined,
    actionIcon = undefined,
    actionLabel = undefined,
    actionTestId = undefined,
    onAction = undefined,
    testId = undefined,
    children
  }: {
    title: string;
    /** A total shown beside the title, such as every property the item has. */
    count?: number;
    /** Icon of the action that opens the full panel behind this section. */
    actionIcon?: string;
    /** Names the action; its tooltip and accessible label. */
    actionLabel?: string;
    actionTestId?: string;
    onAction?: () => void;
    testId?: string;
    children: Snippet;
  } = $props();
</script>

<section class="flex flex-col gap-2 w-full" data-testid={testId}>
  <div class="flex items-center justify-between gap-2 min-h-7">
    <span class="flex items-center gap-1.5 min-w-0">
      <Text content={title} style={TextStyle.SECTION_HEADING_SMALL} />
      {#if count !== undefined}
        <Badge text={count} size={Size.sm} />
      {/if}
    </span>
    {#if actionIcon && actionLabel && onAction}
      <Button
        icon={actionIcon}
        tooltip={actionLabel}
        ariaLabel={actionLabel}
        size={Size.xs}
        style={ButtonStyle.PLAIN}
        testId={actionTestId}
        onclick={() => onAction?.()}
      />
    {/if}
  </div>
  {@render children()}
</section>
