<script lang="ts">
  import VerticalSwitcher from "@21n/ui/elements/switcher/VerticalSwitcher.svelte";
  import { VerticalSwitcherStyle } from "@21n/ui/elements/switcher/switcher.enum";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import type { ISelectItem } from "@21n/ui/elements/select/select.type";
  import type { IToggleItem } from "@21n/ui/elements/toggle/toggle.type";
  import type { ContextZoneViews } from "@nucleum/shell/topNav/contextZone/context-zone";

  let {
    panels,
    views,
    onPresence = undefined
  }: {
    panels: (IToggleItem & { label?: string })[];
    /** The same views the top bar tabs and the keyboard switch between. */
    views: ContextZoneViews;
    /** Reports whether the rail is shown, so the top bar can leave its tabs out. */
    onPresence?: (isShown: boolean) => void;
  } = $props();

  $effect(() => {
    onPresence?.(true);
    return () => onPresence?.(false);
  });

  const items = $derived<ISelectItem[]>(
    panels.map((panel) => ({
      value: String(panel.value),
      label: panel.label ?? panel.tooltip ?? String(panel.value),
      icon: panel.icon
    }))
  );
</script>

<nav
  class="flex flex-col justify-between items-center shrink-0 h-full"
  aria-label="Resource views"
  data-testid="resource-panel-rail"
>
  <VerticalSwitcher
    {items}
    style={VerticalSwitcherStyle.DOT}
    selected={views.active}
    onSwitch={(value) => views.select(String(value))}
    itemProps={{
      activeStatusPlacement: Placement.Left,
      isHideLabel: true
    }}
  />
</nav>
