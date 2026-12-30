<script lang="ts">
  import TextSearchInput from "@21n/ui/compositions/search/TextSearchInput.svelte";
  import LinkSearchResultItem from "@nucleum/features/memory/common/linkbox/LinkSearchResultItem.svelte";
  import type { IPopoverOptions } from "@21n/ui/actions/popover.type";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { type InputLabel, InputStyle } from "@21n/ui/elements/input/input.type";
  import { queryLinkingSearchResults } from "@nucleum/features/memory/linking/link-search";
  import { onMount } from "svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import view from "@21n/ui/environment/view.store";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import { createTypedCollection } from "@nucleum/features/collections/collection.utils";
  import { isValidArrayWithData } from "@21n/shared-utils/obj.utils";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";
  import context from "@nucleum/client/runtime/context.store";
  import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
  import { generateResourceId } from "@nucleum/datafn/id.utils";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import { recentsStore } from "@nucleum/shared-state/resources/recent.store";
  let {
    accessPoint = ResourceAccessPoint.CAPTURE,
    isCollectionsLane = false,
    resultsPlacement = Placement.BottomCenter,
    searchQuery = $bindable(""),
    onSelectCallback = undefined,
    onHideCallback = undefined,
    excludeFromSearch = [],
    onFocus = undefined,
    onHide = undefined,
    onSelect = undefined,
    extensionSearch = undefined
  }: {
    accessPoint?: ResourceAccessPoint;
    isCollectionsLane?: boolean;
    resultsPlacement?: Placement;
    searchQuery?: string;
    onSelectCallback?: ((item: any) => void) | undefined;
    onHideCallback?: (() => void) | undefined;
    excludeFromSearch?: IRecordId[];
    onFocus?: ((event: CustomEvent<void>) => void) | undefined;
    onHide?: ((event: CustomEvent<void>) => void) | undefined;
    onSelect?: ((event: CustomEvent<any>) => void) | undefined;
    extensionSearch?: (query: string, resource?: Resource) => Promise<any[]>;
  } = $props();
  let popoverOptions = $state<IPopoverOptions | undefined>(undefined);
  let inputStyle = $state<InputStyle>(InputStyle.PLAIN);
  let placeholder = $state(
    "Start typing to link to a node or add to a curation"
  );
  let icon = $state("");
  let label = $state<InputLabel | undefined>(undefined);
  let searchInputRef = $state<TextSearchInput | undefined>(undefined);
  let isCreationInProgress = $state(false);

  $effect(() => {
    accessPoint;
    isCollectionsLane;
    resultsPlacement;
    resolveOptions();
  });

  export function focus() {
    searchInputRef?.focus();
    searchInputRef?.showDefaultResults();
  }

  onMount(() => {
    if (isCollectionsLane) {
      focus();
    }
  });

  function resolveOptions() {
    switch (accessPoint) {
      case ResourceAccessPoint.CAPTURE:
        popoverOptions = {
          offsetInPx: 12,
          placement: Placement.TopCenter
        };
        placeholder = "Link to a node or add to a collection";
        inputStyle = InputStyle.PLAIN;
        break;
      case ResourceAccessPoint.NODE_LINKS:
        popoverOptions = {
          placement: Placement.BottomCenter
        };
        placeholder = "Start searching to add a direct link";
        icon = "link";
        inputStyle = InputStyle.BORDERED;
        break;
      case ResourceAccessPoint.CLIPPER:
        popoverOptions = {
          offsetInPx: 6,
          isUseAbsolutePositioning: true,
          placement: resultsPlacement
        };
        placeholder = "Link to a node or add to a collection";
        icon = "link";
        inputStyle = InputStyle.BORDERED;
        break;
    }
    if (isCollectionsLane) {
      popoverOptions = {
        offsetInPx: 4,
        placement: Placement.TopCenter
      };
      placeholder = "Start searching to add to a collection";
      inputStyle = InputStyle.BORDERED;
    }
  }

  /** The resource an input searches, or undefined for nodes and collections. */
  function resolveSearchResource(value: string) {
    if (isCollectionsLane) return Resource.collection;
    if (accessPoint === ResourceAccessPoint.NODE_LINKS) return Resource.node;
    return value?.startsWith("@") ? Resource.collection : undefined;
  }

  function onsearch(
    searchQuery: string,
    onLateResults?: (results: any[]) => void,
    signal?: AbortSignal
  ) {
    let query = searchQuery;
    const resource = resolveSearchResource(searchQuery);
    if (isNameMissing(searchQuery)) {
      query = "";
    } else if (
      searchQuery?.startsWith("@") &&
      accessPoint !== ResourceAccessPoint.NODE_LINKS
    ) {
      query = searchQuery.slice(1);
    }
    if (extensionSearch) return extensionSearch(query, resource);
    return queryLinkingSearchResults(
      query,
      {
        resource,
        exclude: excludeFromSearch,
        collectionResource:
          accessPoint === ResourceAccessPoint.OBJECTIVE
            ? [Resource.objective]
            : accessPoint === ResourceAccessPoint.NODE
              ? [Resource.node]
              : undefined
      },
      onLateResults,
      signal
    );
  }

  function handleSelect(e: CustomEvent) {
    onSelect?.(e);
    onSelectCallback?.(e.detail.item);
    if (searchInputRef && typeof searchInputRef.reset === "function")
      searchInputRef.reset();
  }

  function handleHide() {
    const hideEvent = new CustomEvent<void>("hide");
    onHide?.(hideEvent);
    onHideCallback?.();
  }

  function handleFocus() {
    const focusEvent = new CustomEvent<void>("focus");
    onFocus?.(focusEvent);
  }

  function resolveResourceForCreation(
    accessPoint: ResourceAccessPoint
  ): Resource | undefined {
    switch (accessPoint) {
      case ResourceAccessPoint.CAPTURE:
      case ResourceAccessPoint.CLIPPER:
      case ResourceAccessPoint.NODE:
        return Resource.node;
      case ResourceAccessPoint.OBJECTIVE:
        return Resource.objective;
      default:
        return undefined;
    }
  }

  /** The new collection in a list, or an empty list when saving fails. */
  async function createCollection(label: string, resource: Resource | undefined) {
    try {
      return [await createTypedCollection(label, resource ?? Resource.node)];
    } catch {
      return [];
    }
  }

  /**
   * Whether the input names nothing, such as a bare `@` prefix. It then lists
   * the recent records, and Enter creates nothing before they were read.
   */
  function isNameMissing(value: string | undefined) {
    const hasPrefix =
      isCollectionsLane || accessPoint !== ResourceAccessPoint.NODE_LINKS;
    return !(hasPrefix ? value?.replace(/^@/, "") : value)?.trim();
  }

  /** Whether the recent records this input lists could not be read so far. */
  function isRecentReadMissing(value: string) {
    const resource = resolveSearchResource(value);
    const types = resource ? [resource] : [Resource.node, Resource.collection];
    return types.some((type) => recentsStore.isReadMissing(type));
  }

  async function onEmptyEnter(
    e: CustomEvent<{
      event: KeyboardEvent;
      value: string;
      isSearchInProgress: boolean;
    }>
  ) {
    if (!e.detail.event || !e.detail.value) return;
    if (
      isNameMissing(e.detail.value) &&
      (e.detail.isSearchInProgress || isRecentReadMissing(e.detail.value))
    )
      return;
    isCreationInProgress = true;
    let result: any;
    if (
      isCollectionsLane ||
      ((accessPoint === ResourceAccessPoint.CAPTURE ||
        accessPoint === ResourceAccessPoint.CLIPPER) &&
        (e.detail.event.shiftKey || e.detail.value.startsWith("@")))
    ) {
      let val = e.detail.value;
      if (val.startsWith("@")) {
        val = val.slice(1);
      }
      result = await createCollection(
        val,
        resolveResourceForCreation(accessPoint)
      );
    } else {
      const node = {
        id: generateResourceId(Resource.node),
        label: e.detail.value,
        contentType: NodeType.NODULAR_MARKDOWN,
        body: ""
      };
      await datafn.node.mutate({
        operation: "insert",
        id: node.id,
        record: node
      });
      result = [node];
    }
    if (result && isValidArrayWithData(result)) {
      handleSelect({ detail: { item: result[0] } } as CustomEvent);
      if (searchInputRef && typeof searchInputRef.reset === "function")
        searchInputRef.reset();
    } else {
      toasts.error("Something went wrong. Please try again later.");
    }
    isCreationInProgress = false;
  }

  function resolveEmptyStateLabel(searchQuery: string, isSaving: boolean) {
    if (isSaving) {
      return `Creating...`;
    }
    if (isCollectionsLane || searchQuery?.startsWith("@")) {
      return `No collections found. Press **Enter** to create a new collection`;
    } else if (accessPoint === ResourceAccessPoint.NODE_LINKS) {
      return `No nodes found. Press **Enter** to create a new node`;
    } else {
      return $context.isTouchDevice
        ? `No results found. Press **Enter** to create a new node`
        : `No results found. Press **Enter** to create a new node or **Shift + Enter** to create a new collection`;
    }
  }

  function resolveBottomMessage(accessPoint: ResourceAccessPoint) {
    switch (accessPoint) {
      case ResourceAccessPoint.CAPTURE:
      case ResourceAccessPoint.CLIPPER:
        return "Use **@** prefix to search for collections";
      default:
        return undefined;
    }
  }
</script>

<TextSearchInput
  bind:this={searchInputRef}
  bind:value={searchQuery}
  isInline={isCollectionsLane}
  width={$view.isConstrainedWidth
    ? "w-full"
    : isCollectionsLane && $view.isPortrait
      ? "w-80"
      : undefined}
  style={inputStyle}
  {icon}
  {label}
  searchResultComponent={LinkSearchResultItem}
  searchResultComponentProps={{
    isHideResourceType:
      isCollectionsLane || accessPoint === ResourceAccessPoint.NODE_LINKS
  }}
  {popoverOptions}
  emptyStateLabel={resolveEmptyStateLabel(searchQuery, isCreationInProgress)}
  onSelect={handleSelect}
  onHide={handleHide}
  {onEmptyEnter}
  onFocus={handleFocus}
  searchCallback={onsearch}
  hasLateResults={true}
  {placeholder}
  isShowPopoverOnFocus={true}
  bottomMessage={resolveBottomMessage(accessPoint)}
/>
