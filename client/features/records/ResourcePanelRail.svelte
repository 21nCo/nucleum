<script lang="ts">
  import VerticalSwitcher from "@21n/ui/elements/switcher/VerticalSwitcher.svelte";
  import { VerticalSwitcherStyle } from "@21n/ui/elements/switcher/switcher.enum";
  import { Orientation, Placement } from "@21n/ui/elements/direction.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import type { ISelectItem } from "@21n/ui/elements/select/select.type";
  import type { IToggleItem } from "@21n/ui/elements/toggle/toggle.type";
  import type { ContextZoneViews } from "@nucleum/shell/topNav/contextZone/context-zone";

  let {
    panels,
    views,
    isCompact = false,
    onPresence = undefined
  }: {
    panels: (IToggleItem & { label?: string })[];
    /** The same views the top bar tabs and the keyboard switch between. */
    views: ContextZoneViews;
    /** Shows icons only, with labels as tooltips, where width is short. */
    isCompact?: boolean;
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
  class="order-last shrink-0 h-full flex flex-col items-center px-1.5 pt-3 border-l border-brs2 bg-bgs1 app-framed:border-transparent app-framed:bg-transparent"
  aria-label="Resource views"
  data-testid="resource-panel-rail"
>
  <div class="h-fit">
    <VerticalSwitcher
      {items}
      style={VerticalSwitcherStyle.DOT}
      labelOrientation={Orientation.Vertical}
      selected={views.active}
      onSwitch={(value) => views.select(String(value))}
      itemProps={{
        size: Size.sm,
        activeStatusPlacement: Placement.Left,
        isHideLabel: isCompact
      }}
    />
  </div>
</nav>
