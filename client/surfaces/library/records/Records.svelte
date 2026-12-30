<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import { Arrangement } from "@21n/ui/elements/direction.enum";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import CollectionThumbnail from "@nucleum/features/collections/thumbnail/CollectionThumbnail.svelte";
  import SpaceThumbnail from "@nucleum/features/spaces/thumbnail/SpaceThumbnail.svelte";
  import NodeThumbnail from "@nucleum/features/memory/node/thumbnail/NodeThumbnail.svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import {
    ResourceAccessPoint,
    ResourceAccessPointState
  } from "@nucleum/datafn/resource.type";
  import { bulkEditStore } from "@nucleum/shared-state/resources/bulkedit.store";
  import FileView from "@21n/ui/compositions/files/FileView.svelte";
  import type { INodeThumb } from "@nucleum/features/memory/node/node.type";
  import type {
    ICollection,
    ICollectionThumb
  } from "@nucleum/features/collections/collection.type";
  import type { IProperty } from "@nucleum/features/collections/properties/property.type";
  import type { ISpace } from "@nucleum/features/spaces/space.type";
  import type { IFile } from "@nucleum/shared-state/files/file.type";
  import {
    determineResourceType,
    resourceIdToElementId
  } from "@nucleum/datafn/resource.utils";
  import NodeItems from "@nucleum/features/memory/node/NodeRecords.svelte";
  import LibraryLoadingPulse from "@nucleum/surfaces/library/LibraryLoadingPulse.svelte";
  import ObjectiveThumbnail from "@nucleum/features/focus/goals/thumbnail/GoalThumbnail.svelte";
  import TaskThumbnail from "@nucleum/features/focus/tasks/TaskThumbnail.svelte";
  import TaskRecords from "@nucleum/features/focus/tasks/TaskRecords.svelte";
  import EventThumbnail from "@nucleum/features/calendar/events/EventThumbnail.svelte";
  import type { IObjectiveThumb } from "@nucleum/features/focus/goals/goal.type";
  import type { ITaskThumb } from "@nucleum/features/focus/tasks/task.type";
  import type { ICalendarEvent } from "@nucleum/features/calendar/events/event.type";
  import ScrollViewBottomSpacer from "@21n/ui/compositions/scrollView/ScrollViewBottomSpacer.svelte";

  import { stringify } from "@21n/shared-utils/json.utils";
  import { itemNavigation } from "@21n/ui/actions/itemNavigation.action";
  import {
    createRangeSelection,
    resolveResourceSelectionContext,
    toggleResourceSelection
  } from "@nucleum/features/records/resource.actions";

  import { datafn } from "@nucleum/datafn/datafn.store";
  import { toSvelteDataStore } from "@datafn/svelte";
  import { datafnHeavyComputedSignalOptions } from "@nucleum/datafn/signalCache";
  import { resolveHostVisibility } from "@nucleum/shell/rightPanel/right-panel-visibility";
  import { signalWhileVisible } from "@nucleum/shell/topNav/contextZone/visible-signal";
  type RecordItem =
    | INodeThumb
    | ICollection
    | IFile
    | ISpace
    | IObjectiveThumb
    | ITaskThumb
    | ICalendarEvent;

  let {
    data = [],
    resource = Resource.node,
    arrangement = Arrangement.LIST,
    isOpenInPlace = false,
    size = Size.md,
    accessPoint = ResourceAccessPoint.BROWSER,
    collectionId = undefined,
    accessPointState = ResourceAccessPointState.DEFAULT,
    isPreventDefault = false,
    width = 290,
    isShowLoadingPulseAtTheEnd = false,
    isShowBottomSpacer = false,
    visibleProps = [],
    onClick: onRecordClick = undefined
  }: {
    data?: RecordItem[];
    resource?: Resource;
    arrangement?: Arrangement;
    isOpenInPlace?: boolean;
    size?: Size.sm | Size.md;
    accessPoint?: ResourceAccessPoint;
    /** Collection these records are shown in, if any. */
    collectionId?: string;
    accessPointState?: ResourceAccessPointState;
    isPreventDefault?: boolean;
    width?: number;
    isShowLoadingPulseAtTheEnd?: boolean;
    isShowBottomSpacer?: boolean;
    visibleProps?: IProperty[];
    onClick?: ((event: CustomEvent<RecordItem>) => void) | undefined;
  } = $props();
  const isVisible = resolveHostVisibility();
  let parentBgIndex = 1;
  let multiSelectContext = $derived({
    resource,
    accessPoint
  });
  const collectionIds = $derived.by(() =>
    data
      .filter((item) =>
        resource === Resource.collection ||
        resource === Resource.everything ||
        resource === Resource.unknown
          ? determineResourceType(item.id) === Resource.collection
          : false
      )
      .map((item) => item.id.toString())
  );
  const collectionCountsStore = $derived.by(() => {
    const ids = collectionIds;
    return toSvelteDataStore(
      signalWhileVisible(
        () =>
          datafn.relationCountsSignal(
            {
              resource: Resource.collection,
              relation: "items",
              ids,
              targetFilters: {
                isArchived: { $ne: true },
                trashedAt: { $is_null: true },
                isAncestorInactive: { $ne: true }
              }
            },
            datafnHeavyComputedSignalOptions
          ),
        {
          isVisible,
          resources: [Resource.collection, Resource.node, Resource.objective]
        }
      ),
      { initialData: {} }
    );
  });

  function asNodeThumb(item: RecordItem): INodeThumb {
    return item as INodeThumb;
  }

  function asCollection(item: RecordItem): ICollectionThumb {
    return item as unknown as ICollectionThumb;
  }

  function asSpace(item: RecordItem): ISpace {
    return item as ISpace;
  }

  function asGoal(item: RecordItem): IObjectiveThumb {
    return item as IObjectiveThumb;
  }

  function asTask(item: RecordItem): ITaskThumb {
    return item as ITaskThumb;
  }

  function asFile(item: RecordItem): IFile {
    return item as IFile;
  }

  function asEvent(item: RecordItem): ICalendarEvent {
    return item as ICalendarEvent;
  }

  function asNodeList(items: RecordItem[]): INodeThumb[] {
    return items as INodeThumb[];
  }

  function asTaskList(items: RecordItem[]): ITaskThumb[] {
    return items as ITaskThumb[];
  }

  function resolveMouseEvent(event: MouseEvent | CustomEvent) {
    return event instanceof MouseEvent ? event : undefined;
  }

  /**
   * Whether a click adds the item to the selection: the selection is in the
   * list's context, or in the item's own context that Space selects in, which
   * can differ from the list's, such as a node's in a list of every resource.
   */
  function isClickInSelectionContext(item: RecordItem) {
    const { context } = bulkEditStore.getState();
    if (!context) return false;
    return (
      stringify(context, { isPreventReplacer: true }) ===
        stringify(multiSelectContext, { isPreventReplacer: true }) ||
      (isSelectable &&
        bulkEditStore.matchesContext(resolveItemSelectionContext(item)))
    );
  }

  function handleClick(e: MouseEvent | CustomEvent, item: RecordItem) {
    if (isPreventDefault) {
      const clickEvent = new CustomEvent<any>("click", { detail: item });
      onRecordClick?.(clickEvent);
      return;
    }
    const isMatchingContext = isClickInSelectionContext(item);
    const result = isMatchingContext
      ? bulkEditStore.clickHandler(item.id)
      : false;
    if (!result) {
      navigation.resourceClickHandler(resolveMouseEvent(e), item.id, {
        isInPlace: isOpenInPlace,
        origin: accessPoint
      });
    }
  }

  function resolveElementItem(element: HTMLElement) {
    const id = element.getAttribute("data-id");
    return data.find((item) => item.id?.toString() === id);
  }

  function openFromKeyboard(element: HTMLElement, event: KeyboardEvent) {
    const item = resolveElementItem(element);
    if (!item) return;
    if (isPreventDefault) {
      onRecordClick?.(new CustomEvent<any>("click", { detail: item }));
      return;
    }
    navigation.resourceClickHandler(event, item.id, {
      isInPlace: isOpenInPlace,
      origin: accessPoint
    });
  }

  /**
   * Access point id the item's thumbnail selects with: node and goal
   * thumbnails pass their own id, which only the Library and the resource
   * browser drop, so elsewhere each of them has a selection context of its own.
   */
  function resolveThumbnailAccessPointId(item: RecordItem) {
    const resourceType = determineResourceType(item.id);
    return resourceType === Resource.node ||
      resourceType === Resource.objective
      ? item.id
      : undefined;
  }

  function resolveItemSelectionContext(item: RecordItem) {
    return resolveResourceSelectionContext(
      item.id,
      accessPoint,
      resolveThumbnailAccessPointId(item)
    );
  }

  function toggleFromKeyboard(element: HTMLElement) {
    const item = resolveElementItem(element);
    if (!item) return;
    toggleResourceSelection(
      item.id,
      accessPoint,
      resolveThumbnailAccessPointId(item)
    );
  }

  const selectRange = createRangeSelection();
  const isSelectable = $derived(
    accessPoint !== ResourceAccessPoint.PICKER &&
      accessPoint !== ResourceAccessPoint.MAP &&
      !isPreventDefault
  );
  /** Ranges need one selection context shared by every item in the list. */
  const isRangeSelectable = $derived(
    isSelectable &&
      data.every(
        (item) => resolveItemSelectionContext(item).accessPointId === undefined
      )
  );

  /**
   * Whether the selection context the list's thumbnails select in holds a
   * selection, which Escape clears before the highlight. Lists sharing that
   * context, such as Starred and the rest of the Library, share the answer.
   */
  function hasSelectionInContext() {
    if (bulkEditStore.getState().selectedIds.length === 0) return false;
    return data.some((item) =>
      bulkEditStore.matchesContext(resolveItemSelectionContext(item))
    );
  }

  function extendFromKeyboard(
    elements: HTMLElement[],
    isNewRange: boolean,
    anchorElement: HTMLElement
  ) {
    const anchor = resolveElementItem(anchorElement);
    if (!anchor) return;
    const resourceType = determineResourceType(anchor.id);
    const items = elements
      .map(resolveElementItem)
      .filter(
        (item): item is RecordItem =>
          !!item && determineResourceType(item.id) === resourceType
      );
    if (!bulkEditStore.matchesContext(resolveItemSelectionContext(anchor))) {
      toggleResourceSelection(
        anchor.id,
        accessPoint,
        resolveThumbnailAccessPointId(anchor)
      );
      isNewRange = true;
    }
    selectRange(
      items.map((item) => item.id),
      isNewRange
    );
  }
</script>

<div
  class="flex flex-col w-full h-full"
  use:itemNavigation={{
    itemSelector: "[id^='thumbnail-'][data-id]",
    onOpen: openFromKeyboard,
    onToggle: isSelectable ? toggleFromKeyboard : undefined,
    onExtend: isRangeSelectable ? extendFromKeyboard : undefined,
    hasSelection: hasSelectionInContext
  }}
>
  <!-- <div class={cn("flex h-full w-full gap-4 flex-row flex-wrap content-start")}> -->
  {#if resource === Resource.node && arrangement === Arrangement.MASONRY}
    <NodeItems
      nodes={asNodeList(data)}
      {arrangement}
      density={3}
      {accessPoint}
    />
  {:else if resource === Resource.task && accessPoint === ResourceAccessPoint.LIBRARY}
    <TaskRecords
      data={asTaskList(data)}
      {arrangement}
      {accessPoint}
      {parentBgIndex}
    />
  {:else}
    <div
      style={arrangement === Arrangement.GRID &&
      accessPoint !== ResourceAccessPoint.BROWSER
        ? `--colw: ${width}px`
        : undefined}
      class={cn(
        `h-full w-full content-start`,
        {
          "flex flex-col": arrangement === Arrangement.LIST,
          "grid grid-cols-[repeat(auto-fill,minmax(var(--colw),1fr))]":
            arrangement === Arrangement.GRID &&
            accessPoint !== ResourceAccessPoint.BROWSER,
          "grid grid-cols-2":
            arrangement === Arrangement.GRID &&
            accessPoint === ResourceAccessPoint.BROWSER,
          "cw:gap-3 gap-4": arrangement === Arrangement.GRID
        },
        arrangement === Arrangement.LIST && {
          "gap-2": resource !== Resource.node,
          "gap-6": resource === Resource.node
        }
      )}
    >
      {#each data as item (item)}
        {#if resource === Resource.everything || resource === Resource.unknown}
          {@const resourceType = determineResourceType(item.id)}
          {#if resourceType === Resource.node}
            <NodeThumbnail
              item={asNodeThumb(item)}
              {accessPoint}
              accessPointId={item.id}
              {parentBgIndex}
              {arrangement}
              onClick={(event) => handleClick(event, item)}
            />
          {:else if resourceType === Resource.collection}
            <CollectionThumbnail
              item={asCollection(item)}
              {size}
              {accessPoint}
              {accessPointState}
              {arrangement}
              itemCount={$collectionCountsStore[item.id.toString()]}
              onClick={(e) => handleClick(e, item)}
            />
          {:else if resourceType === Resource.space}
            <SpaceThumbnail
              item={asSpace(item)}
              {size}
              {accessPoint}
              {accessPointState}
              {arrangement}
              onClick={(e) => handleClick(e, item)}
            />
          {:else if resourceType === Resource.objective}
            <ObjectiveThumbnail
              item={asGoal(item)}
              {accessPoint}
              accessPointId={item.id}
              {collectionId}
              {arrangement}
              {visibleProps}
              onClick={(e) => handleClick(e, item)}
            />
          {:else if resourceType === Resource.task}
            <TaskThumbnail
              item={asTask(item)}
              {accessPoint}
              {arrangement}
              {parentBgIndex}
            />
          {:else if resourceType === Resource.event}
            <EventThumbnail
              item={asEvent(item)}
              {accessPoint}
              {arrangement}
              onClick={(e) => handleClick(e, item)}
            />
          {:else}
            <div
              class="h-72 w-80 border border-brs3 rounded-md hover:border-aps1 grow"
            >
              {item.label ?? "Untitled"}
            </div>
          {/if}
        {:else if resource === Resource.node && arrangement !== Arrangement.MASONRY}
          <NodeThumbnail
            item={asNodeThumb(item)}
            {accessPoint}
            accessPointId={item.id}
            {parentBgIndex}
            {arrangement}
            onClick={(event) => handleClick(event, item)}
          />
        {:else if resource === Resource.objective && arrangement !== Arrangement.MASONRY}
          <ObjectiveThumbnail
            item={asGoal(item)}
            {accessPoint}
            accessPointId={item.id}
            {collectionId}
            {arrangement}
            {visibleProps}
            onClick={(e) => handleClick(e, item)}
          />
        {:else if resource === Resource.task && arrangement !== Arrangement.MASONRY}
          <TaskThumbnail
            item={asTask(item)}
            {accessPoint}
            {parentBgIndex}
            {arrangement}
            onClick={(e) => handleClick(e, item)}
          />
        {:else if resource === Resource.collection}
          <CollectionThumbnail
            item={asCollection(item)}
            {size}
            {accessPoint}
            {accessPointState}
            {arrangement}
            itemCount={$collectionCountsStore[item.id.toString()]}
            onClick={(e) => handleClick(e, item)}
          />
        {:else if resource === Resource.space}
          <SpaceThumbnail
            item={asSpace(item)}
            {size}
            {accessPoint}
            {accessPointState}
            {arrangement}
            onClick={(e) => handleClick(e, item)}
          />
        {:else if resource === Resource.file}
          <UnstyledButton
            id={resourceIdToElementId("thumbnail", item.id, accessPoint)}
            data-id={item.id}
            class="relative h-40"
            onclick={(e) => handleClick(e, item)}
          >
            <FileView
              file={asFile(item)}
              isLazyLoad={true}
              isUseThumbnailIfAvailable={true}
              class={cn("h-full w-full rounded-md object-cover", {})}
            />
          </UnstyledButton>
        {:else if resource === Resource.event}
          <EventThumbnail
            item={asEvent(item)}
            {accessPoint}
            {arrangement}
            onClick={(e) => handleClick(e, item)}
          />
        {/if}
      {/each}
      {#if isShowLoadingPulseAtTheEnd}
        <LibraryLoadingPulse {resource} {arrangement} isTail={true} />
      {/if}
      {#if isShowBottomSpacer}
        <ScrollViewBottomSpacer />
      {/if}
    </div>
  {/if}
</div>
