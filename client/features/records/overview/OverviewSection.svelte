<svelte:options runes={true} />

<script lang="ts">
  import type { Snippet } from "svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import Badge from "@21n/ui/elements/text/Badge.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import {
    elementControlShape as shape,
    cardRadiusClass
  } from "@21n/ui/environment/control-shape";
  import { useRightPanelDesign } from "@nucleum/features/records/right-panel-design.svelte";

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

  /** The right panel design this section follows, inside a right panel. */
  const design = useRightPanelDesign();
  /** A card section can fold away its content. */
  let isCollapsed = $state(false);
</script>

{#snippet action()}
  {#if actionIcon && actionLabel && onAction}
    <Button
      icon={actionIcon}
      tooltip={actionLabel}
      ariaLabel={actionLabel}
      size={Size.sm}
      isSquare={true}
      style={ButtonStyle.GHOST}
      testId={actionTestId}
      onclick={() => onAction?.()}
    />
  {/if}
{/snippet}

{#if $design === "cards"}
  <section
    class={cn(
      "flex flex-col w-full border border-brs2 bg-bgs1 shadow-sm",
      cardRadiusClass($shape)
    )}
    data-testid={testId}
  >
    <div class="flex items-center justify-between gap-2 h-11 pl-2 pr-2">
      <Button
        style={ButtonStyle.GHOST}
        size={Size.sm}
        ariaExpanded={!isCollapsed}
        class="!justify-start gap-1.5 min-w-0 !px-1.5 text-b2 font-medium"
        onclick={() => (isCollapsed = !isCollapsed)}
      >
        <span
          class={cn("flex text-fgs3 transition-transform", {
            "-rotate-90": isCollapsed
          })}
        >
          <Icon icon="ph:caret-down-light" size={Size.xs} />
        </span>
        <span class="truncate">{title}</span>
        {#if count !== undefined}
          <span class="text-fgs3 font-normal">{count}</span>
        {/if}
      </Button>
      {@render action()}
    </div>
    {#if !isCollapsed}
      <div class="flex flex-col px-3 pb-3">
        {@render children()}
      </div>
    {/if}
  </section>
{:else}
  <section class="flex flex-col gap-2 w-full" data-testid={testId}>
    <div class="flex items-center justify-between gap-2 min-h-7">
      <span class="flex items-center gap-1.5 min-w-0">
        <Text content={title} style={TextStyle.SECTION_HEADING_SMALL} />
        {#if count !== undefined}
          <Badge text={count} size={Size.sm} />
        {/if}
      </span>
      {@render action()}
    </div>
    {@render children()}
  </section>
{/if}
