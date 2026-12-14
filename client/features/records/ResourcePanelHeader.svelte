<script lang="ts">
  import { untrack } from "svelte";
  import BoxSwitcher from "@21n/ui/elements/switcher/BoxSwitcher.svelte";
  import type { ISelectItem } from "@21n/ui/elements/select/select.type";
  import type { IToggleItem } from "@21n/ui/elements/toggle/toggle.type";
  import type { ContextZoneViews } from "@nucleum/shell/topNav/contextZone/context-zone";
  import { getPanelRailHost } from "@nucleum/features/records/panel-rail-host.svelte";

  let {
    panels,
    views,
    onPresence = undefined
  }: {
    panels: (IToggleItem & { label?: string })[];
    /** The same views the top bar tabs and the keyboard switch between. */
    views: ContextZoneViews;
    /** Reports whether the switcher is shown, so the top bar can leave its tabs out. */
    onPresence?: (isShown: boolean) => void;
  } = $props();

  const panelRailHost = getPanelRailHost();

  $effect(() => {
    const report = onPresence;
    untrack(() => {
      report?.(true);
      if (panelRailHost) panelRailHost.placement = "top";
    });
    return () => untrack(() => report?.(false));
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
  class="flex w-full items-center justify-end gap-2 px-2 border-b border-brs2 h-10 min-h-10 shrink-0"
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
  />
</nav>
