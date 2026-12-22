<script lang="ts">
  import BoxSwitcher from "@21n/ui/elements/switcher/BoxSwitcher.svelte";
  import BoxButton from "@21n/ui/elements/button/BoxButton.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import type { ISelectItem } from "@21n/ui/elements/select/select.type";
  import type { IToggleItem } from "@21n/ui/elements/toggle/toggle.type";
  import type { ContextZoneViews } from "@nucleum/shell/topNav/contextZone/context-zone";
  import {
    focusPendingToggle,
    toggleRightPanel
  } from "@nucleum/features/records/right-panel-collapse";
  import { framedRightPanelDesign as design } from "@nucleum/features/records/right-panel-design.svelte";
  import { cn } from "@21n/ui/environment/presentation";

  let {
    panels,
    views,
    extraView = undefined,
    onCloseExtraView = undefined,
    isCollapsible = true
  }: {
    panels: (IToggleItem & { label?: string })[];
    /** The same views the keyboard switches between. */
    views: ContextZoneViews;
    /**
     * An open view that the switcher does not list, such as Side note or
     * Properties from the menu. It shows as the selected item, with a button
     * inside its cell, after the label, that closes it.
     */
    extraView?: ISelectItem;
    /** Closes the extra view, back to the panel's first view. */
    onCloseExtraView?: () => void;
    /** Offers the button that hides the right panel; objectives keep theirs shown. */
    isCollapsible?: boolean;
  } = $props();

  const items = $derived<ISelectItem[]>([
    ...panels.map((panel) => ({
      value: String(panel.value),
      label: panel.label ?? panel.tooltip ?? String(panel.value),
      icon: panel.icon
    })),
    ...(extraView ? [extraView] : [])
  ]);
  const selected = $derived(
    extraView ? String(extraView.value) : views.active
  );

  let collapseCell = $state<HTMLElement | undefined>();
  $effect(() => {
    if (collapseCell) focusPendingToggle("hide", collapseCell);
  });
</script>

{#snippet collapseButton()}
  {#if isCollapsible}
    <div
      bind:this={collapseCell}
      class="flex items-center justify-center w-10 h-10 shrink-0 app-framed:w-auto app-framed:h-auto"
    >
      <BoxButton
        icon="ph:sidebar"
        tooltip="Hide right panel"
        ariaLabel="Hide right panel"
        size={Size.sm}
        testId="resource-panel-collapse"
        onclick={() => toggleRightPanel(true)}
      />
    </div>
  {/if}
{/snippet}

<nav
  class={cn("flex w-full items-center justify-between gap-2 shrink-0", {
    "pl-2 h-10 min-h-10 border-b border-brs2": $design === "current",
    "h-16 min-h-16 px-3": $design === "cards"
  })}
  aria-label="Resource views"
  data-testid="resource-panel-header"
>
  <div class="flex items-center gap-1 min-w-0 h-full">
    <BoxSwitcher
      options={items}
      {selected}
      onSelect={(event) => {
        if (event.detail !== undefined) views.select(String(event.detail));
      }}
      isExpandOnActiveForIcon={true}
      isTablist={true}
      ariaLabel="Views"
      closable={extraView && onCloseExtraView
        ? {
            value: String(extraView.value),
            label: extraView.label ?? "view",
            testId: "resource-panel-close-view",
            onClose: onCloseExtraView
          }
        : undefined}
    />
  </div>
  {@render collapseButton()}
</nav>
