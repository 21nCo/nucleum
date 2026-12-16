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
  import ResourcePanelHeader from "@nucleum/features/records/ResourcePanelHeader.svelte";
  import type { ISelectItem } from "@21n/ui/elements/select/select.type";
  import { properCase } from "@21n/shared-utils/text.utils";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import { getPanelHeaderHost } from "@nucleum/features/records/panel-header-host.svelte";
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
    hasRightPanel = false,
    isRightPanelCollapsible = true,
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
    /**
     * Whether the page lays its right panel out beside the body, at a wide
     * width. The views then switch from the top of that panel, not the top bar.
     */
    hasRightPanel?: boolean;
    /** Offers the button that hides the right panel. */
    isRightPanelCollapsible?: boolean;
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
  const panelHeaderHost = getPanelHeaderHost();
  /**
   * Whether the views switch from the top of the right panel. While the
   * panel is hidden they stay out of the top bar too, until it shows again.
   */
  const isPanelHeaderOffered = $derived(
    !!panelHeaderHost &&
      isInContextZone &&
      hasRightPanel &&
      panels.length > 1 &&
      !$resourceStore.isInFocusMode
  );

  /** Saves any open editor, then leaves edit mode. */
  function closeEditMode() {
    finishEditMode($resourceStore.id.toString(), () =>
      $resourceStore.closeEditMode()
    );
  }

  /** Views a page shows as its first view, which are never extra views. */
  const firstViewPanels: string[] = [
    ResourcePanelType.DEFAULT,
    ResourcePanelType.NONE,
    ResourcePanelType.CONTENT,
    ResourcePanelType.OVERVIEW,
    ResourcePanelType.INFO
  ];

  /**
   * An open view the switcher does not list, such as Side note or Properties
   * opened from the menu, named and drawn as the menu shows it.
   */
  const extraView = $derived.by<ISelectItem | undefined>(() => {
    const active = $resourceStore.panel;
    if (
      !active ||
      firstViewPanels.includes(active) ||
      panels.some((panel) => String(panel.value) === active)
    )
      return undefined;
    const item = (contextMenuResolver?.() ?? [])
      .flatMap((group) => group.items)
      .find((menuItem) => String(menuItem.value) === active);
    return {
      value: active,
      label: item?.label ?? properCase(active),
      icon: item?.icon
    };
  });

  /** Closes an extra view, back to the panel's first view. */
  function closeExtraView() {
    const first = panels[0]?.value;
    if (first !== undefined) $resourceStore.switchPanel(String(first));
  }

  $effect(() => {
    if (!panelHeaderHost || !isPanelHeaderOffered) return;
    panelHeaderHost.header = panelHeader;
    return () => {
      if (panelHeaderHost.header === panelHeader) panelHeaderHost.header = undefined;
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
{#snippet panelHeader()}
  <ResourcePanelHeader
    {panels}
    {views}
    {extraView}
    onCloseExtraView={closeExtraView}
    isCollapsible={isRightPanelCollapsible}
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
      isPanelTabsHidden={isPanelHeaderOffered}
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
