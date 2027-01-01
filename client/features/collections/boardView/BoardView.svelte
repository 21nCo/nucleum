<script lang="ts">
  import type {
    ICollectionItem,
    ICollectionItemPropertyValue,
    ICollectionView
  } from "@nucleum/features/collections/collection.type";
  import {
    compareObjects,
    isValidArrayWithData
  } from "@21n/shared-utils/obj.utils";
  import BoardPane from "@nucleum/features/collections/boardView/BoardPane.svelte";
  import CollectionItems from "@nucleum/features/collections/CollectionItems.svelte";
  import {
    calculateGroupingCounts,
    resolveOptionsForGrouping,
    UNASSIGNED_VALUE
  } from "@nucleum/features/collections/collection.utils";
  import {
    determineResourceType,
    extractResourceIdFromElementId,
    isSameResource,
    resourceInList
  } from "@nucleum/datafn/resource.utils";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import ScrollViewBottomSpacer from "@21n/ui/compositions/scrollView/ScrollViewBottomSpacer.svelte";
  import type { ISelectValue } from "@21n/ui/elements/select/select.type";
  import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
  import type { IActiveCollectionStore } from "../collection.store";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";
  import {
    type IPropertyValue,
    PropertyType
  } from "@nucleum/features/collections/properties/property.type";
  import {
    resolveIsMultiSelectProperty,
    resolveSelectPropertySelection
  } from "@nucleum/features/collections/properties/property.utils";
  import {
    forgetRefusedEdits,
    isHoldingSaves,
    READ_WAIT_LIMIT_MS,
    readWithHeldChanges,
    saveNoteMutation
  } from "@nucleum/features/memory/node/held-note-saves";

  import { ChangedElsewhereError } from "@nucleum/features/records/reported-save-error";

  let {
    collection,
    view,
    data = $bindable([]),
    isBoardOverflow = false
  }: {
    collection: IActiveCollectionStore;
    view: ICollectionView;
    data?: ICollectionItem[];
    isBoardOverflow?: boolean;
  } = $props();

  let boardCounts = $derived(calculateGroupingCounts(data, view.groupBy));
  let groups = $derived(
    resolveOptionsForGrouping(
      view.groupBy,
      $collection.properties ?? [],
      boardCounts,
      { isBoardView: true }
    )
  );

  /** The latest move of each card; an older one that is refused leaves the card where it is. */
  const latestMoves = new Map<string, object>();

  /** A rating above the current scale can stay in its group but cannot be assigned by a drop. */
  function wouldAssignAboveScaleRating(
    propertyId: IRecordId,
    currentValue: IPropertyValue | null | undefined,
    destination: ISelectValue | undefined
  ) {
    if (typeof destination !== "number" || destination === currentValue) return false;
    const property = $collection.properties?.find(resourceInList(propertyId));
    return (
      property?.type === PropertyType.RATING &&
      destination > (property.config?.scale ?? 5)
    );
  }

  async function handleDropItem(e: any) {
    const itemParam = e.detail.item;
    if (!itemParam) return;
    const itemId = extractResourceIdFromElementId(itemParam);
    if (!itemId) return;
    const matchesItem = (node: ICollectionItem) => isSameResource(node.id, itemId);
    const previousItem = data.find(matchesItem);
    /** Updates the shown properties without changing the other cards. */
    function showPropertyValues(propertyValues: ICollectionItem["propertyValues"]) {
      data = data.map((node) => matchesItem(node) ? { ...node, propertyValues } : node);
    }
    let storedValues: ICollectionItemPropertyValue[] = [];
    const item = await readWithHeldChanges(async (held) => {
      const stored = await collection.selectItem(itemId);
      storedValues = [stored?.propertyValues ?? []].flat();
      return stored && held.apply(stored);
    }, READ_WAIT_LIMIT_MS, {
      protectUnverifiedRecords: true,
      onUnverifiedAccount: () => {
        if (data.find(matchesItem) === previousItem) showPropertyValues(storedValues);
        return undefined;
      }
    });
    if (!item) return;
    let itemPropertyValues: ICollectionItemPropertyValue[] = Array.isArray(
      item.propertyValues
    )
      ? [...item.propertyValues]
      : [];
    let isChangesPresent = false;
    const currentGroupValue = itemPropertyValues.find(
      (property: ICollectionItemPropertyValue) =>
        isSameResource(property.id, view.groupBy)
    )?.value;
    const currentSubGroupValue = itemPropertyValues.find(
      (property: ICollectionItemPropertyValue) =>
        isSameResource(property.id, view.subGroupBy)
    )?.value;

    if (
      wouldAssignAboveScaleRating(view.groupBy, currentGroupValue, e.detail.group) ||
      wouldAssignAboveScaleRating(view.subGroupBy, currentSubGroupValue, e.detail.subGroup)
    ) return;

    const groupValueChange = assignValueIfApplicable(
      currentGroupValue,
      e.detail.group,
      itemPropertyValues,
      view.groupBy
    );
    if (groupValueChange) {
      itemPropertyValues = groupValueChange;
      isChangesPresent = true;
    }
    const subGroupValueChange = assignValueIfApplicable(
      currentSubGroupValue,
      e.detail.subGroup,
      itemPropertyValues,
      view.subGroupBy
    );
    if (subGroupValueChange) {
      itemPropertyValues = subGroupValueChange;
      isChangesPresent = true;
    }

    if (!isChangesPresent) return;
    const resourceType = determineResourceType(itemId);
    if (resourceType === Resource.unknown) return;
    const earlierValues: unknown[] = [item.propertyValues ?? []].flat();
    const moved = itemPropertyValues.filter(
      (value) => !earlierValues.includes(value)
    );
    const move = {};
    latestMoves.set(itemId, move);
    showPropertyValues(itemPropertyValues);
    /** Held saves are combined by property; DataFn's own delay keeps only the last change. */
    const saved = isHoldingSaves() ? moved : itemPropertyValues;
    const save = saveNoteMutation(resourceType, {
      operation: "relate",
      id: itemId,
      relations: {
        propertyValues: saved.map((propertyValue) => ({
          $ref: propertyValue.id.toString(),
          fromResource: resourceType.toString(),
          collectionId: propertyValue.collectionId ?? collection.id,
          value: propertyValue.value
        }))
      },
      debounceKey: "propertyValues-" + itemId,
      debounceMs: 1500
    });
    try {
      await save;
    } catch (error) {
      if (error instanceof ChangedElsewhereError) throw error;
      const shown = data.find((node) => isSameResource(node.id, itemId));
      if (
        latestMoves.get(itemId) === move &&
        compareObjects(shown?.propertyValues, itemPropertyValues)
      ) {
        const isMoved = ({ id }: { id: IRecordId }) =>
          moved.some((value) => isSameResource(value.id, id));
        showPropertyValues([
          ...itemPropertyValues.filter((value) => !isMoved(value)),
          ...storedValues.filter(isMoved)
        ]);
        forgetRefusedEdits(
          itemId,
          moved.map(({ id }) => id.toString())
        );
      }
      throw error;
    }

    function assignValueIfApplicable(
      currentValue: IPropertyValue | null | undefined,
      newValue: ISelectValue | undefined,
      nodePropValues: ICollectionItemPropertyValue[],
      propertyId: IRecordId
    ) {
      if (!propertyId || newValue == null || newValue === "") return;
      if (currentValue === newValue) return;
      const selected = Array.isArray(currentValue) ? currentValue : [];
      if (typeof newValue === "string" && selected.includes(newValue)) return;

      const propertyConfig = $collection.properties?.find(
        resourceInList(propertyId)
      );
      if (!propertyConfig) return;
      const isMultiSelect = resolveIsMultiSelectProperty(propertyConfig);
      let value: IPropertyValue | null = newValue;
      if (newValue === UNASSIGNED_VALUE) {
        if (currentValue == null || (Array.isArray(currentValue) && !currentValue.length)) return;
        if (isMultiSelect) value = [];
        else if (propertyConfig.type === PropertyType.RATING || propertyConfig.type === PropertyType.CHECKBOX) value = null;
      } else if (isMultiSelect && typeof newValue === "string") {
        const isSavedText = typeof currentValue === "string" && currentValue !== UNASSIGNED_VALUE;
        value = isSavedText
          ? resolveSelectPropertySelection(currentValue, newValue, { isMultiSelect })
          : [...selected, newValue];
      }
      return [
        ...nodePropValues.filter((property) => !isSameResource(property.id, propertyId)),
        { id: propertyId, collectionId: collection.id, value }
      ];
    }
  }
</script>

{#if isValidArrayWithData(groups)}
  <div class="w-full h-full flex overflow-x-auto overflow-y-hidden gap-4">
    {#each groups as group}
      <BoardPane
        {collection}
        {view}
        {group}
        {isBoardOverflow}
        {data}
        onDropItem={handleDropItem}
      />
    {/each}
  </div>
{:else}
  <CollectionItems
    resource={$collection.resource}
    items={data}
    arrangement={view.arrangement}
    density={view.density}
    isHidePreview={view.isHideThumbnailPreview}
    isHideTitle={view.isHideThumbnailTitle}
    isDraggable={false}
    accessPoint={ResourceAccessPoint.COLLECTION}
    accessPointId={collection.id}
    visibleProps={$collection.properties?.filter((x) =>
      view.properties?.some(resourceInList(x))
    )}
  />
  <ScrollViewBottomSpacer />
{/if}
