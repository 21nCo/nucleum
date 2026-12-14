<script lang="ts">
  import { untrack } from "svelte";
  import VerticalSwitcher from "@21n/ui/elements/switcher/VerticalSwitcher.svelte";
  import { VerticalSwitcherStyle } from "@21n/ui/elements/switcher/switcher.enum";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import type { ISelectItem } from "@21n/ui/elements/select/select.type";
  import type { IToggleItem } from "@21n/ui/elements/toggle/toggle.type";
  import type { ContextZoneViews } from "@nucleum/shell/topNav/contextZone/context-zone";
  import { getPanelRailHost } from "@nucleum/features/records/panel-rail-host.svelte";

  let {
    panels,
    views,
    style = VerticalSwitcherStyle.DOT,
    onPresence = undefined
  }: {
    panels: (IToggleItem & { label?: string })[];
    /** The same views the top bar tabs and the keyboard switch between. */
    views: ContextZoneViews;
    /** How the switcher marks the active view. */
    style?: VerticalSwitcherStyle;
    /** Reports whether the rail is shown, so the top bar can leave its tabs out. */
    onPresence?: (isShown: boolean) => void;
  } = $props();

  const panelRailHost = getPanelRailHost();

  $effect(() => {
    const report = onPresence;
    untrack(() => {
      report?.(true);
      if (panelRailHost) panelRailHost.placement = "side";
    });
    return () => untrack(() => report?.(false));
  });

  /** The bar styles mark the active view on the panel side, like the gradient. */
  const markerPlacement = $derived(
    style === VerticalSwitcherStyle.BAR || style === VerticalSwitcherStyle.BAR_V2
      ? Placement.Right
      : Placement.Left
  );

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
    {style}
    selected={views.active}
    onSwitch={(value) => views.select(String(value))}
    itemProps={{
      activeStatusPlacement: markerPlacement,
      isHideLabel: true,
      isGradientReversed: true
    }}
  />
</nav>
