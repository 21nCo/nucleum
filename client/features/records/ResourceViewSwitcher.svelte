<script lang="ts">
  import { finishEditMode } from "@nucleum/shared-state/resources/edit-mode-finish";
  import type { Snippet } from "svelte";
  import type { Readable } from "svelte/store";
  import type { IToggleItem } from "@21n/ui/elements/toggle/toggle.type";
  import type { IContextMenuItem } from "@21n/ui/elements/contextMenu/context-menu.type";
  import type {
    AccessMode,
    IResourcePageWithPanels
  } from "@nucleum/datafn/resource.type";
  import view from "@21n/ui/environment/view.store";
  import ResourcePanelSwitcher from "@nucleum/features/records/ResourcePanelSwitcher.svelte";
  import ResourcePanelRail from "@nucleum/features/records/ResourcePanelRail.svelte";
  import ResourcePanelHeader from "@nucleum/features/records/ResourcePanelHeader.svelte";
  import { Variants } from "@iterbar/svelte";
  import { VerticalSwitcherStyle } from "@21n/ui/elements/switcher/switcher.enum";
  import { getPanelRailHost } from "@nucleum/features/records/panel-rail-host.svelte";
  import ContextZoneContent from "@nucleum/shell/topNav/contextZone/ContextZoneContent.svelte";
  import { withResourceActionKeys } from "@nucleum/features/records/resource-action-keys";
  import { isInPlaceResource } from "@nucleum/shared-state/resources/in-place-resource";
  import ContextActions from "@nucleum/shell/topNav/contextZone/ContextActions.svelte";
  import { determineResourceType } from "@nucleum/datafn/resource.utils";
  import {
    contextZone,
    isContextZoneAccessMode,
    isResourceInContextZone,
    getContextZonePane,
    type ContextZoneViews
  } from "@nucleum/shell/topNav/contextZone/context-zone";

  let {
    resourceStore,
    panels,
    isConstrainedWidth = false,
    accessMode = undefined,
    onAction = undefined,
    isFloatingHidden = false,
    contextMenuResolver = undefined,
    title = undefined,
    isTitleHidden = false,
    aboveTitle = undefined,
    isEditBarShown = false
  }: {
    resourceStore: Readable<IResourcePageWithPanels>;
    panels: IToggleItem[];
    isConstrainedWidth?: boolean;
    accessMode?: AccessMode;
    onAction?: ((detail: IContextMenuItem["value"]) => void) | undefined;
    /** Hides the floating bar, such as while the content scrolls down. */
    isFloatingHidden?: boolean;
    contextMenuResolver?:
      | (() =>
          | {
              group: string;
              items: IContextMenuItem[];
            }[]
          | undefined)
      | undefined;
    /** Replaces the context zone title while the tabs show there. */
    title?: Snippet;
    /** Hides the context zone title, such as while the body shows it. */
    isTitleHidden?: boolean;
    /** Small row above the context zone title, such as an objective's parents. */
    aboveTitle?: Snippet;
    /**
     * Keeps the close-edit-mode bar at the bottom for a resource whose edit
     * mode edits more than its title, such as an objective's details.
     */
    isEditBarShown?: boolean;
  } = $props();

  const isInPlace = isInPlaceResource();
  const isKeyedMenu = $derived(isContextZoneAccessMode(accessMode) || isInPlace);
  const keyedMenuResolver = $derived(
    contextMenuResolver && isKeyedMenu
      ? () => withResourceActionKeys(contextMenuResolver?.() ?? [])
      : contextMenuResolver
  );
  const isContextZoneHosted = contextZone.isHosted;
  const contextZoneEntryWidth = contextZone.entryWidth;
  const isInContextZone = $derived(
    isResourceInContextZone(
      $isContextZoneHosted,
      $view,
      accessMode,
      isInPlace
    )
  );

  const views = $derived<ContextZoneViews>({
    values: panels.map((panel) => String(panel.value)),
    active: $resourceStore.panel,
    select: (value) => {
      if (value !== $resourceStore.panel) $resourceStore.switchPanel(value);
    }
  });
  const contextZonePane = getContextZonePane();
  /** Rails on the page; switching the rail's style can mount the new one before the old one leaves. */
  let panelRailCount = $state(0);
  const isPanelRailShown = $derived(panelRailCount > 0);
  const isPanelRailOffered = $derived(
    panels.length > 1 && !$resourceStore.isInFocusMode
  );
  const panelRailHost = getPanelRailHost();

  /** Saves any open editor, then leaves edit mode. */
  function closeEditMode() {
    finishEditMode($resourceStore.id.toString(), () =>
      $resourceStore.closeEditMode()
    );
  }

  $effect(() => {
    if (!panelRailHost || !isInContextZone || !isPanelRailOffered) return;
    panelRailHost.rail = panelSwitcherSlot;
    return () => {
      if (panelRailHost.rail === panelSwitcherSlot) panelRailHost.rail = undefined;
    };
  });

  $effect(() => {
    if (isInContextZone || panels.length < 2) return;
    return contextZone.registerViews(contextZonePane, {
      get views() {
        return views;
      }
    });
  });
</script>

{#if contextMenuResolver && $resourceStore.id}
  <ContextActions
    id={$resourceStore.id.toString()}
    resource={determineResourceType($resourceStore.id)}
    resolve={() => keyedMenuResolver?.() ?? []}
    {onAction}
    isEnabled={isKeyedMenu}
  />
{/if}
{#snippet railOfStyle(style: VerticalSwitcherStyle)}
  <ResourcePanelRail
    {panels}
    {views}
    {style}
    onPresence={(isShown) => (panelRailCount += isShown ? 1 : -1)}
  />
{/snippet}

{#snippet dotRail()}{@render railOfStyle(VerticalSwitcherStyle.DOT)}{/snippet}
{#snippet barRail()}{@render railOfStyle(VerticalSwitcherStyle.BAR)}{/snippet}
{#snippet barV2Rail()}{@render railOfStyle(VerticalSwitcherStyle.BAR_V2)}{/snippet}
{#snippet gradientRail()}{@render railOfStyle(VerticalSwitcherStyle.GRADIENT)}{/snippet}
{#snippet bgRail()}{@render railOfStyle(VerticalSwitcherStyle.BG)}{/snippet}

{#snippet panelRail()}
  <Variants
    slot="resource-rail-type"
    variants={{
      dot: { snippet: dotRail },
      bar: { snippet: barRail },
      "bar-v2": { snippet: barV2Rail },
      gradient: { snippet: gradientRail },
      bg: { snippet: bgRail }
    }}
    descriptions={{
      dot: "DOT: accent icon with a dot under the active view, as now",
      bar: "BAR: a bar along the active view's edge",
      "bar-v2": "BAR_V2: a rounded bar on the active view, a faint track on the rest",
      gradient: "GRADIENT: an accent gradient behind the active view",
      bg: "BG: an accent fill behind the active view"
    }}
    default="dot"
  />
{/snippet}

{#snippet panelTabsInTopBar()}{/snippet}

{#snippet panelHeaderOnPanel()}
  <ResourcePanelHeader
    {panels}
    {views}
    onPresence={(isShown) => (panelRailCount += isShown ? 1 : -1)}
  />
{/snippet}

{#snippet panelSwitcherSlot()}
  <Variants
    slot="resource-panel-switcher"
    variants={{
      rail: { snippet: panelRail },
      "top-bar": { snippet: panelTabsInTopBar },
      "panel-top": { snippet: panelHeaderOnPanel }
    }}
    descriptions={{
      rail: "Vertical rail between the body and the right panel",
      "top-bar": "Tabs in the top bar context zone, as now",
      "panel-top": "Switcher on top of the right panel, like the calendar day's Timeline / Overview / Notes"
    }}
    default="rail"
  />
{/snippet}

{#if isInContextZone}
  <ContextZoneContent
    isInlineFallback={false}
    {views}
    {title}
    {isTitleHidden}
    isNested={isInPlace}
    {aboveTitle}
    onCloseEditMode={isEditBarShown && $resourceStore.isInEditMode
      ? closeEditMode
      : undefined}
  >
    <ResourcePanelSwitcher
      variant="tabs"
      entryWidth={$contextZoneEntryWidth}
      isPanelTabsHidden={isPanelRailShown && isPanelRailOffered}
      {resourceStore}
      {panels}
      {isConstrainedWidth}
      {accessMode}
      {onAction}
      contextMenuResolver={keyedMenuResolver}
    />
  </ContextZoneContent>
  {#if isEditBarShown}
    <ResourcePanelSwitcher
      variant="edit-bar"
      {resourceStore}
      {panels}
      {accessMode}
    />
  {/if}
{:else}
  <ResourcePanelSwitcher
    {resourceStore}
    {panels}
    {isConstrainedWidth}
    {accessMode}
    {onAction}
    {isFloatingHidden}
    contextMenuResolver={keyedMenuResolver}
  />
{/if}
