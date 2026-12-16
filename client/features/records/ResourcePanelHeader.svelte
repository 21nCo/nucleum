<script lang="ts">
  import BoxSwitcher from "@21n/ui/elements/switcher/BoxSwitcher.svelte";
  import BoxButton from "@21n/ui/elements/button/BoxButton.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import type { ISelectItem } from "@21n/ui/elements/select/select.type";
  import type { IToggleItem } from "@21n/ui/elements/toggle/toggle.type";
  import type { ContextZoneViews } from "@nucleum/shell/topNav/contextZone/context-zone";
  import { setRightPanelCollapsed } from "@nucleum/features/records/right-panel-collapse";

  let {
    panels,
    views,
    isCollapsible = true
  }: {
    panels: (IToggleItem & { label?: string })[];
    /** The same views the keyboard switches between. */
    views: ContextZoneViews;
    /** Offers the button that hides the right panel; objectives keep theirs shown. */
    isCollapsible?: boolean;
  } = $props();

  const items = $derived<ISelectItem[]>(
    panels.map((panel) => ({
      value: String(panel.value),
      label: panel.label ?? panel.tooltip ?? String(panel.value),
      icon: panel.icon
    }))
  );
</script>

<nav
  class="flex w-full items-center justify-between gap-2 pl-2 border-b border-brs2 h-10 min-h-10 shrink-0"
  aria-label="Resource views"
  data-testid="resource-panel-header"
>
  <BoxSwitcher
    options={items}
    selected={views.active}
    onSelect={(event) => {
      if (event.detail !== undefined) views.select(String(event.detail));
    }}
    isExpandOnActiveForIcon={true}
    isTablist={true}
    ariaLabel="Views"
  />
  {#if isCollapsible}
    <div class="flex items-center justify-center w-10 h-10 shrink-0">
      <BoxButton
        icon="ph:sidebar"
        tooltip="Hide right panel"
        ariaLabel="Hide right panel"
        size={Size.sm}
        testId="resource-panel-collapse"
        onclick={() => setRightPanelCollapsed(true)}
      />
    </div>
  {/if}
</nav>
