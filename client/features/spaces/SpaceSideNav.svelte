<script lang="ts">
  import SpaceStartView from "@nucleum/features/spaces/SpaceStartView.svelte";
  import { resolveTargetLabel } from "@nucleum/features/spaces/space.utils";
  import { resolveSpaceStartItems } from "@nucleum/features/spaces/space-start";
  import {
    readSpaceRecents,
    recordSpaceRecent
  } from "@nucleum/features/spaces/space-recents";
  import { onDestroy, onMount, tick, untrack, type Snippet } from "svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import {
    holdSpaceReturn,
    isMaximizedNow,
    takeSpaceReturn
  } from "@nucleum/features/spaces/space-maximize-return";
  import { toSvelteStore } from "@datafn/svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape } from "@21n/ui/environment/control-shape";
  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import type { IAvatar } from "@21n/ui/elements/avatarPicker/avatar.type";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { determineResourceType } from "@nucleum/datafn/resource.utils";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import {
    acquireDnDPage,
    appStore
  } from "@nucleum/shared-state/app-context/app.store";
  import {
    SpaceNavItemType,
    type ISpaceItemTarget,
    type ISpaceNavItem,
    type ISpaceResourceNavItem
  } from "@nucleum/features/spaces/space.type";
  import type {
    ISpaceNavContext,
    SpaceKeyboardMove
  } from "@nucleum/features/spaces/space-nav.type";
  import { ActiveSpaceStore } from "@nucleum/features/spaces/space.store";
  import { confirmSpaceItemDelete } from "@nucleum/features/spaces/space.actions";
  import SpaceNavItem from "@nucleum/features/spaces/SpaceNavItem.svelte";
  import SpaceAddPanel from "@nucleum/features/spaces/SpaceAddPanel.svelte";
  import Capture from "@nucleum/features/memory/capture/Capture.svelte";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";
  import SpaceResourceRenderer from "@nucleum/features/spaces/SpaceResourceRenderer.svelte";
  import { useContextZoneSubViews } from "@nucleum/shell/topNav/contextZone/context-zone-sub-views.svelte";
  import { getContextZonePane } from "@nucleum/shell/topNav/contextZone/context-zone";
  import {
    hasLayerInFront,
    isKeyTargetPane
  } from "@nucleum/shell/shortcuts/page-keys";
  import { scrollToHeading } from "@nucleum/features/spaces/space-heading-scroll";
  import {
    collectResourceItems,
    findItem,
    findParentId,
    flattenNavItems,
    isSpaceItemOpenable
  } from "@nucleum/features/spaces/space.utils";

  let {
    spaceId,
    focusChain,
    isEmbedded = false,
    header,
    onFocusSpace
  }: {
    spaceId: string;
    /** Spaces open above this one, from the root down. */
    focusChain: string[];
    isEmbedded?: boolean;
    header: Snippet;
    onFocusSpace: (spaceId: string) => void;
  } = $props();

  const store = ActiveSpaceStore.resolve(spaceId);
  const product = $derived($appStore.product);
  const isPageCreatable = $derived(isSpaceItemOpenable(Resource.node, product));
  const items = $derived($store?.items ?? []);
  const isEditMode = $derived(Boolean($store?.isInEditMode));
  /** Every row the editor can change, sections' children included. */
  const editableCount = $derived(flattenNavItems(items).length);
  /** What the space showed before its item was maximized, when minimized back. */
  const spaceReturn = untrack(() => takeSpaceReturn(spaceId));
  let selectedItemId = $state<string | null>(spaceReturn?.itemId ?? null);
  /**
   * Set while Capture is open in the content area to write a new node, with
   * the section the node is added to.
   */
  let captureTarget = $state<{ parentId?: string } | undefined>(undefined);
  /**
   * A record opened from inside the selected item, such as one of its sub
   * objectives; shown in place of the item until another item is chosen.
   */
  let drilledResource = $state<
    { resourceId: string; resourceType: Resource } | undefined
  >(spaceReturn?.drilled);
  /** Items recently opened in this space on this device, for its start view. */
  let recentIds = $state<string[]>(readSpaceRecents(spaceId));
  let activeHeadingId = $state<string | undefined>(undefined);
  let targetSectionId = $state<string | null>(null);
  let collapsedIds = $state(new Set<string>());
  let expandedIds = $state(new Set<string>());
  let editingItemId = $state<string | null>(null);
  let draggedItemId = $state<string | null>(null);
  let isRootDragOver = $state(false);
  let contentElement = $state<HTMLElement>();
  let scrollRequest = 0;
  let cancelScroll: (() => void) | undefined;
  let releaseDnDPage: (() => void) | undefined;

  const resourceIds = $derived(
    [
      ...new Set(
        collectResourceItems(items).map((item) => item.resourceId.toString())
      )
    ].sort()
  );
  const resourceIdsKey = $derived(resourceIds.join(","));
  const targetsStore = $derived.by(() => {
    const ids = resourceIdsKey ? resourceIdsKey.split(",") : [];
    const fields = [
      "id",
      "label",
      "avatar",
      "isArchived",
      "isStarred",
      "trashedAt"
    ];
    return toSvelteStore<Record<string, ISpaceItemTarget>>(
      datafn.recordsByIdsSignal({
        ids,
        selectByResource: {
          [Resource.node]: [...fields, "contentType", "text"],
          [Resource.collection]: fields,
          [Resource.objective]: fields,
          [Resource.space]: fields
        },
        metadata: { includeTrashed: true, includeArchived: true }
      }),
      { initialData: {} }
    );
  });
  const targets = $derived($targetsStore.data ?? {});
  const isTargetsLoaded = $derived(!$targetsStore.loading);
  const selectedItem = $derived(
    selectedItemId ? findItem(items, selectedItemId) : undefined
  );
  const selectedResource = $derived(
    selectedItem?.type === SpaceNavItemType.RESOURCE
      ? (selectedItem as ISpaceResourceNavItem)
      : undefined
  );
  const startItems = $derived(
    resolveSpaceStartItems({
      items,
      targets,
      recentIds,
      isOpenable: isAutoOpenable
    })
  );
  const targetSection = $derived(
    targetSectionId ? findItem(items, targetSectionId) : undefined
  );

  onMount(() => {
    releaseDnDPage = acquireDnDPage();
  });

  onDestroy(() => {
    releaseDnDPage?.();
    cancelHeadingScroll();
    const shownId =
      drilledResource?.resourceId ?? selectedResource?.resourceId.toString();
    if (selectedItemId && shownId && isMaximizedNow(shownId)) {
      holdSpaceReturn({
        spaceId,
        itemId: selectedItemId,
        drilled: drilledResource
      });
    }
  });

  $effect(() => {
    if (!isEditMode) {
      editingItemId = null;
      targetSectionId = null;
      draggedItemId = null;
    }
  });

  /**
   * A space opens with no item shown, on its start view. Only a selection that
   * stops being openable, such as a trashed or removed item, is cleared.
   */
  $effect(() => {
    if (!isTargetsLoaded || !selectedItemId) return;
    const current = findItem(items, selectedItemId);
    if (
      current?.type === SpaceNavItemType.RESOURCE &&
      (isAutoOpenable(current as ISpaceResourceNavItem) ||
        isSteppableSpace(current as ISpaceResourceNavItem))
    )
      return;
    navRevision += 1;
    selectedItemId = null;
    drilledResource = undefined;
    activeHeadingId = undefined;
    cancelHeadingScroll();
  });

  function isAutoOpenable(item: ISpaceResourceNavItem) {
    const target = targets[item.resourceId.toString()];
    return (
      item.resourceType !== Resource.space &&
      isSpaceItemOpenable(item.resourceType, product) &&
      !!target &&
      !target.trashedAt
    );
  }

  /**
   * Lists the record items whose rows the side nav shows, in tree order: only
   * a section shows its children, and only while it is not collapsed.
   */
  function collectShownResourceItems(
    list: ISpaceNavItem[]
  ): ISpaceResourceNavItem[] {
    return list.flatMap((item) => {
      if (item.type === SpaceNavItemType.RESOURCE)
        return [item as ISpaceResourceNavItem];
      if (item.type === SpaceNavItemType.SECTION && !collapsedIds.has(item.id))
        return collectShownResourceItems(item.children ?? []);
      return [];
    });
  }

  function cancelHeadingScroll() {
    scrollRequest++;
    cancelScroll?.();
    cancelScroll = undefined;
  }

  /** Shows a record opened from inside the selected item, in its place. */
  function openWithinItem(id: string) {
    navRevision += 1;
    const resourceType = determineResourceType(id as never);
    if (
      resourceType === Resource.unknown ||
      id === selectedResource?.resourceId?.toString()
    ) {
      drilledResource = undefined;
      return;
    }
    drilledResource = { resourceId: id, resourceType };
  }

  /** Steps back: from a record opened inside the item, else closes the item. */
  export function goBack() {
    closeItem();
  }

  /** Closes whatever is open, leaving the space with no item shown. */
  export function deselect() {
    navRevision += 1;
    drilledResource = undefined;
    captureTarget = undefined;
    selectedItemId = null;
    activeHeadingId = undefined;
    cancelHeadingScroll();
  }

  function closeItem() {
    navRevision += 1;
    if (drilledResource) {
      drilledResource = undefined;
      return;
    }
    selectedItemId = null;
    activeHeadingId = undefined;
    cancelHeadingScroll();
  }

  /** A sub space in the side nav that can be stepped onto and opened. */
  function isSteppableSpace(item: ISpaceResourceNavItem) {
    const target = targets[item.resourceId.toString()];
    return (
      item.resourceType === Resource.space &&
      !!target &&
      !target.trashedAt &&
      !focusChain.includes(item.resourceId.toString())
    );
  }

  const itemListViews = useContextZoneSubViews(
    () => ({
      values: collectShownResourceItems(items)
        .filter((item) => isAutoOpenable(item) || isSteppableSpace(item))
        .map((item) => item.id),
      active: selectedItemId ?? undefined,
      select: (id) => {
        const item = findItem(items, id);
        if (item?.type !== SpaceNavItemType.RESOURCE) return;
        releaseRowFocus();
        const resource = item as ISpaceResourceNavItem;
        if (resource.resourceType === Resource.space) activateSpace(resource);
        else openItem(resource);
      }
    }),
    { axis: "vertical" }
  );

  /** Opens an item, or closes it when it is already the one shown. */
  function toggleItem(item: ISpaceResourceNavItem) {
    if (item.id === selectedItemId && !drilledResource) {
      deselect();
      return;
    }
    openItem(item);
  }

  function openItem(item: ISpaceResourceNavItem) {
    navRevision += 1;
    captureTarget = undefined;
    drilledResource = undefined;
    itemListViews.touch();
    selectedItemId = item.id;
    recentIds = recordSpaceRecent(spaceId, item.id);
    activeHeadingId = undefined;
    cancelHeadingScroll();
  }

  /** Opens a page and scrolls its content to a heading. */
  async function openHeading(item: ISpaceResourceNavItem, headingId: string) {
    navRevision += 1;
    captureTarget = undefined;
    drilledResource = undefined;
    selectedItemId = item.id;
    recentIds = recordSpaceRecent(spaceId, item.id);
    activeHeadingId = headingId;
    cancelHeadingScroll();
    const request = scrollRequest;
    await tick();
    if (request !== scrollRequest) return;
    cancelScroll = scrollToHeading(() => contentElement, headingId);
  }

  /**
   * Marks a sub space as the active row without opening it, as stepping with
   * the keyboard does; Enter or its Open button opens it.
   */
  function activateSpace(item: ISpaceResourceNavItem) {
    navRevision += 1;
    captureTarget = undefined;
    drilledResource = undefined;
    itemListViews.touch();
    selectedItemId = item.id;
    activeHeadingId = undefined;
    cancelHeadingScroll();
  }

  /**
   * Whether the content area shows the preview of a sub space stepped onto,
   * which Enter opens: not while Capture or a record opened from an item
   * covers it.
   */
  const isSubSpacePreviewShown = $derived(
    !captureTarget &&
      !drilledResource &&
      selectedResource?.resourceType === Resource.space
  );

  const keyPane = getContextZonePane();
  let rootElement = $state<HTMLDivElement | undefined>();

  /**
   * Stepping onto another row with the keyboard moves the selection, so a
   * row button that kept focus from an earlier click lets it go; Enter then
   * acts on the new row rather than the old one.
   */
  function releaseRowFocus() {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && rootElement?.contains(focused)) {
      focused.blur();
    }
  }

  /**
   * Enter opens the sub space the keyboard stepped onto, only while this
   * space's pane is the one the user works in, nothing is in front of it,
   * and the key comes from the page itself or a plain part of the space.
   */
  function onWindowKeydown(event: KeyboardEvent) {
    if (
      event.key !== "Enter" ||
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      !isSubSpacePreviewShown ||
      !isSpaceEnterTarget(event.target) ||
      hasLayerInFront() ||
      !isKeyTargetPane(keyPane, rootElement)
    )
      return;
    event.preventDefault();
    focusSpace(selectedResource!);
  }

  const interactiveSelector = [
    "input",
    "textarea",
    "select",
    "button",
    "a[href]",
    "[contenteditable]:not([contenteditable='false'])",
    "[role='button']",
    "[role='link']",
    "[role='option']",
    "[role='menuitem']",
    "[role='tab']",
    "[role='textbox']",
    "[role='dialog']"
  ].join(",");

  /**
   * Whether Enter came from the page body or a part of this space that does
   * not handle Enter itself.
   */
  function isSpaceEnterTarget(target: EventTarget | null) {
    if (target === document.body || target === document.documentElement) {
      return true;
    }
    return (
      target instanceof Element &&
      !!rootElement?.contains(target) &&
      !target.closest(interactiveSelector)
    );
  }

  function focusSpace(item: ISpaceResourceNavItem) {
    onFocusSpace(item.resourceId.toString());
  }

  function selectSection(id: string) {
    if (isEditMode) targetSectionId = targetSectionId === id ? null : id;
    else toggle(id, true);
  }

  function toggle(id: string, isSection: boolean) {
    if (isSection) {
      const next = new Set(collapsedIds);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      collapsedIds = next;
      return;
    }
    const next = new Set(expandedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    expandedIds = next;
  }

  async function rename(id: string, label: string) {
    editingItemId = null;
    await store.updateNavItemLabel(id, label);
  }

  function confirmDelete(item: ISpaceNavItem, label: string) {
    confirmSpaceItemDelete({
      store,
      item,
      label,
      onConfirm: () => {
        if (targetSectionId === item.id) targetSectionId = null;
      }
    });
  }

  async function addSection(parentId?: string) {
    const id = await store.addSection({ label: "New section", parentId });
    if (!id) return;
    if (parentId) {
      const next = new Set(collapsedIds);
      next.delete(parentId);
      collapsedIds = next;
    }
    editingItemId = id;
  }

  /** Opens Capture in the content area; its saved nodes join the space. */
  function startCapture(parentId?: string) {
    navRevision += 1;
    drilledResource = undefined;
    captureTarget = { parentId };
  }

  /**
   * Adds the nodes a Capture saved to the section it was opened for, even
   * when the user moved on before the save finished. Only while that Capture
   * is still the one shown does it close and open the saved note.
   */
  async function addCapturedNodes(
    nodes: { id: IRecordId }[],
    target: { parentId?: string }
  ) {
    const isShown = captureTarget === target;
    if (isShown) captureTarget = undefined;
    let since = navRevision;
    for (const node of nodes) {
      const isOpened = await addRecord(
        { id: node.id.toString(), label: "" },
        target.parentId,
        { isOpened: isShown, since }
      );
      if (isOpened) since = navRevision;
    }
  }

  /** A Capture's save and close handlers, bound to the target it opened for. */
  function captureHandlers(target: { parentId?: string }) {
    return {
      onSaved: (nodes: { id: IRecordId }[]) => addCapturedNodes(nodes, target),
      onClose: () => {
        if (captureTarget !== target) return;
        navRevision += 1;
        captureTarget = undefined;
      }
    };
  }

  /** Adds a divider and starts naming it; the label is optional. */
  async function addDivider(parentId?: string) {
    const id = await store.addDivider({ parentId });
    if (id) editingItemId = id;
  }

  /**
   * Advances with every change of what the side nav shows, made by the user
   * or the space, so a late save can tell that the user moved on meanwhile,
   * even back to where they were.
   */
  let navRevision = 0;

  /** Adds a record to the space; true when it opened the added item. */
  async function addRecord(
    record: {
      id: string;
      label: string;
      avatar?: IAvatar;
    },
    parentId: string | undefined,
    options: {
      isOpened?: boolean;
      /** The navigation revision when the add began; opens only if unchanged. */
      since?: number;
    } = {}
  ) {
    const before = options.since ?? navRevision;
    const newId = await store.addResource({
      resourceId: record.id,
      label: record.label,
      avatar: record.avatar,
      parentId
    });
    if (!newId) return false;
    if (parentId) {
      const next = new Set(collapsedIds);
      next.delete(parentId);
      collapsedIds = next;
    }
    const added = findItem(store.readItems(), newId) as
      ISpaceResourceNavItem | undefined;
    if (
      options.isOpened !== false &&
      before === navRevision &&
      added &&
      added.resourceType !== Resource.space &&
      isSpaceItemOpenable(added.resourceType, product)
    ) {
      openItem(added);
      return true;
    }
    return false;
  }

  async function keyboardMove(id: string, move: SpaceKeyboardMove) {
    if (move === "up" || move === "down") await store.moveNavItem(id, move);
    else if (move === "indent") {
      await store.indentNavItem(id);
      const parentId = findParentId(store.readItems(), id);
      if (parentId && collapsedIds.has(parentId)) {
        const next = new Set(collapsedIds);
        next.delete(parentId);
        collapsedIds = next;
      }
    } else await store.outdentNavItem(id);
    await tick();
    document
      .querySelector<HTMLElement>(
        `li[data-id="${CSS.escape(id)}"] [data-role="space-item-main"]`
      )
      ?.focus();
  }

  async function drop(detail: {
    itemId: string;
    targetId: string;
    position: "before" | "after" | "inside";
  }) {
    draggedItemId = null;
    isRootDragOver = false;
    await store.moveNavItemRelative(detail);
  }

  function onRootDragOver(event: DragEvent) {
    if (!isEditMode || !draggedItemId) return;
    event.preventDefault();
    isRootDragOver = true;
  }

  async function onRootDrop(event: DragEvent) {
    if (!isEditMode || !draggedItemId) return;
    event.preventDefault();
    const itemId = draggedItemId;
    draggedItemId = null;
    isRootDragOver = false;
    await store.moveNavItemToParent({ itemId, parentId: undefined });
  }

  const nav: ISpaceNavContext = $derived({
    product,
    activeItemId: selectedItemId,
    activeHeadingId,
    isEditMode,
    targetSectionId,
    collapsedIds,
    expandedIds,
    editingItemId,
    draggedItemId,
    targets,
    isTargetsLoaded,
    loopIds: new Set([...focusChain, spaceId]),
    onOpen: toggleItem,
    onOpenHeading: openHeading,
    onFocusSpace: focusSpace,
    onSelectSection: selectSection,
    onToggle: toggle,
    onStartEdit: (id) => (editingItemId = id),
    onRename: rename,
    onCancelEdit: () => (editingItemId = null),
    onDelete: confirmDelete,
    onAddSection: addSection,
    onUpdateItem: (id, patch) => {
      void store.updateNavItem(id, patch);
    },
    onDragStart: (id) => {
      draggedItemId = id;
      isRootDragOver = false;
    },
    onDragEnd: () => {
      draggedItemId = null;
      isRootDragOver = false;
    },
    onDrop: drop,
    onKeyboardMove: keyboardMove
  });
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div
  class="flex h-full w-full overflow-hidden"
  data-testid="space-sidenav"
  bind:this={rootElement}
>
  <aside
    class={cn(
      "flex flex-col h-full shrink-0 border-r border-brs3 bg-bgs1 gap-3 app-framed:border-r-0 app-framed:bg-bgs2 app-framed:m-2 app-framed:h-[calc(100%-1rem)] app-framed:rounded-[var(--app-panel-radius)] app-framed:overflow-hidden",
      {
        "w-80 min-w-[18rem] max-w-[20rem]": !isEmbedded,
        "w-72 min-w-[16rem]": isEmbedded
      }
    )}
    aria-label="Space navigation"
  >
    {@render header()}
    {#if isEditMode}
      <div
        class="flex items-center gap-2 mx-2 px-3 py-2 rounded-lg app-rounded:rounded-xl bg-aps3 text-aps1 text-b3"
        data-testid="space-edit-banner"
      >
        <Icon icon="edit" size={Size.sm} class="stroke-current" />
        <span class="font-medium">Editing items</span>
        <span class="ml-auto text-b4">
          {editableCount}
          {editableCount === 1 ? "item" : "items"}
        </span>
      </div>
    {/if}
    <nav class="flex-1 overflow-auto w-full" aria-label="Space items">
      {#if items.length === 0}
        <div class="flex h-full items-center justify-center px-3">
          <EmptyStatusView
            mainText="No items yet"
            subText={isEditMode
              ? "Search below to add pages, collections, goals or other spaces"
              : "Choose Edit items to start building this space"}
            isSearchContext={false}
          />
        </div>
      {:else}
        <ul class="flex flex-col py-1 w-full" data-testid="space-nav-tree">
          {#each items as navItem (navItem.id)}
            <SpaceNavItem item={navItem} depth={0} {nav} />
          {/each}
        </ul>
        {#if isEditMode && draggedItemId}
          <div
            role="region"
            aria-label="Drop here to move to the top level"
            class={cn(
              "mx-2 my-2 py-2 rounded-md border border-dashed text-center text-b3 transition-colors",
              {
                "border-aps1 text-aps1 bg-aps3/30": isRootDragOver,
                "border-brs3 text-fgs3": !isRootDragOver
              }
            )}
            ondragover={onRootDragOver}
            ondragleave={() => (isRootDragOver = false)}
            ondrop={onRootDrop}
          >
            Drop here to move to the top level
          </div>
        {/if}
      {/if}
    </nav>
    {#if isEditMode}
      <SpaceAddPanel
        class="px-3 pb-3"
        {product}
        {spaceId}
        {focusChain}
        {items}
        {targetSection}
        parentBgIndex={$elementControlShape.isFramed ? 2 : 1}
        hint="Drag the grip, or Alt and the arrow keys, to reorder."
        onClearTarget={() => (targetSectionId = null)}
        onSelect={addRecord}
        onAddSection={() =>
          addSection(targetSection ? targetSectionId! : undefined)}
        onAddDivider={() =>
          addDivider(targetSection ? targetSectionId! : undefined)}
        onCreateNode={() =>
          startCapture(targetSection ? targetSectionId! : undefined)}
      />
    {/if}
  </aside>
  <main
    class="flex-1 min-w-0 h-full overflow-auto"
    bind:this={contentElement}
    data-testid="space-content"
  >
    {#if captureTarget}
      {@const target = captureTarget}
      <div class="w-full h-full" data-testid="space-capture">
        {#key target}
          <Capture {...captureHandlers(target)} />
        {/key}
      </div>
    {:else if isSubSpacePreviewShown && selectedResource}
      {@const space = selectedResource}
      <div
        class="flex h-full items-center justify-center px-6"
        data-testid="space-sub-space-preview"
      >
        <EmptyStatusView
          mainText={(targets[space.resourceId.toString()]
            ? resolveTargetLabel(targets[space.resourceId.toString()])
            : undefined) ||
            space.label ||
            "Sub space"}
          subText="Sub space. Press Enter to open it."
          actionText="Open"
          onclick={() => focusSpace(space)}
          isSearchContext={false}
        />
      </div>
    {:else if !drilledResource && !selectedResource && isTargetsLoaded}
      <SpaceStartView
        recent={startItems.recent}
        starred={startItems.starred}
        {targets}
        hasItems={items.length > 0}
        onOpen={openItem}
        onNewPage={isPageCreatable ? () => startCapture() : undefined}
        onEditItems={() => store.setEditMode(true)}
      />
    {:else}
      <SpaceResourceRenderer
        resourceId={(drilledResource?.resourceId ??
          selectedResource?.resourceId) as never}
        resourceType={drilledResource?.resourceType ??
          selectedResource?.resourceType}
        onClose={closeItem}
        onOpen={openWithinItem}
      />
    {/if}
  </main>
</div>
