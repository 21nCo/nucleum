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
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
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
      size={Size.xs}
      style={ButtonStyle.PLAIN}
      testId={actionTestId}
      onclick={() => onAction?.()}
    />
  {/if}
{/snippet}

{#if $design === "cards"}
  <section
    class={cn(
      "flex flex-col w-full border border-brs2 bg-bgs1 shadow-sm",
      $shape.isRounded ? "rounded-2xl" : "rounded-lg"
    )}
    data-testid={testId}
  >
    <div class="flex items-center justify-between gap-2 h-11 pl-2 pr-2">
      <button
        type="button"
        class="flex items-center gap-1.5 min-w-0 h-8 px-1.5 rounded-md hover:bg-bgs2 text-fgs1 text-b2 font-medium"
        aria-expanded={!isCollapsed}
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
      </button>
      {@render action()}
    </div>
    {#if !isCollapsed}
      <div class="flex flex-col px-3 pb-3">
        {@render children()}
      </div>
    {/if}
  </section>
{:else if $design === "canvas"}
  <section class="flex flex-col gap-2 w-full" data-testid={testId}>
    <div class="flex items-center justify-between gap-2 min-h-6">
      <span
        class="flex items-center gap-1.5 min-w-0 text-[0.6875rem] leading-4 font-semibold uppercase tracking-[0.08em] text-fgs3"
      >
        {title}
        {#if count !== undefined}
          <span class="font-normal">· {count}</span>
        {/if}
      </span>
      {@render action()}
    </div>
    {@render children()}
  </section>
{:else if $design === "sheet"}
  <section class="flex flex-col gap-1 w-full" data-testid={testId}>
    <div class="flex items-center justify-between gap-2 min-h-8">
      <span class="flex items-center gap-1.5 min-w-0 text-b1 font-semibold text-fgs1">
        {title}
        {#if count !== undefined}
          <span class="text-b2 font-normal text-fgs3">{count}</span>
        {/if}
      </span>
      {@render action()}
    </div>
    {@render children()}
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
