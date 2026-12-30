<script lang="ts">
  import {
    canStarLibraryResource,
    createLibraryQuery,
    resolveLibraryReadResources
  } from "./library-query";
  import { readable, writable } from "svelte/store";
  import {
    LIBRARY_DEFAULT_SUBTYPE,
    resolveLibrarySubTypeOptions
  } from "./library-route";
  import {
    resolveLibraryArrangement,
    resolveLibraryEmptyStateMessage,
    resolveLibraryFooterMessage
  } from "./library-pane-presentation";

  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import Records from "@nucleum/surfaces/library/records/Records.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import ScrollViewBottomSpacer from "@21n/ui/compositions/scrollView/ScrollViewBottomSpacer.svelte";
  import { Arrangement, Orientation } from "@21n/ui/elements/direction.enum";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import {
    ResourceAccessPoint,
    ResourceAccessPointState
  } from "@nucleum/datafn/resource.type";
  import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
  import { BulkEditor } from "@nucleum/features/records/bulk-editor";
  import { subscribeToDirectCopyCommits } from "@nucleum/features/records/resource.actions";
  import { bulkEditStore } from "@nucleum/shared-state/resources/bulkedit.store";

  import LibrarySearchBox from "@nucleum/surfaces/library/LibrarySearchBox.svelte";
  import { CollectionType } from "@nucleum/features/collections/collection.type";
  import { rootNodeTypeList } from "@nucleum/features/memory/node/node.type";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";

  import {
    activeResourceFilter,
    archivedResourceFilter
  } from "@nucleum/datafn/resource-filters";
  import { debouncer } from "@21n/shared-utils/debounce";
  import { type IRecordId, SearchType } from "@nucleum/schema/legacy/data.type";
  import LibraryLoadingPulse from "@nucleum/surfaces/library/LibraryLoadingPulse.svelte";
  import view from "@21n/ui/environment/view.store";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { intersection } from "@21n/ui/actions/intersection.action";
  import context from "@nucleum/client/runtime/context.store";
  import { Embed } from "@nucleum/client/runtime/context.type";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import InlineSyncingFeedback from "@nucleum/shell/sync/InlineSyncingFeedback.svelte";
  import Toggle from "@21n/ui/elements/toggle/Toggle.svelte";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import { onDestroy, onMount, untrack } from "svelte";
  import { page } from "$app/stores";
  import InlineSearchBar from "@21n/ui/elements/InlineSearchBar.svelte";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
  import { UIState } from "@nucleum/shared-state/preferences/ui-state/uiState.type";
  import SwitchInput from "@21n/ui/elements/toggle/SwitchInput.svelte";
  import DropDown from "@21n/ui/elements/dropdown/DropDown.svelte";
  import { fade, fly } from "svelte/transition";
  import {
    availableResources,
    removeDuplicatesFilter,
    resourceAction
  } from "@nucleum/datafn/resource.utils";
  import TaskLibrary from "@nucleum/features/focus/tasks/TaskLibrary.svelte";
  import LibrarySubTypeSwitcher from "@nucleum/features/records/ResourceSubtypeSwitcher.svelte";
  import type { SubType } from "@nucleum/surfaces/library/library.type";
  import { isCustomLibrary } from "@nucleum/shared-state/resources/library.utils";
  import LinkTagsControlPanel from "@nucleum/features/memory/linking/LinkTagsControlPanel.svelte";
  import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
  import {
    routeSubTypeSwitcherParams,
    type SubTypeSwitcherParams
  } from "@nucleum/features/records/subtype-switcher-params";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import { dragSelection } from "@21n/ui/actions/dragSelection.action";
  import { datafn, datafnRuntime, type NucleumDatafnRuntime } from "@nucleum/datafn/datafn.store";
  import { toSvelteStore } from "@datafn/svelte";
  import { datafnHeavyComputedSignalOptions } from "@nucleum/datafn/signalCache";
  import {
    createPagedListStore,
    mergePagedRecords,
    PAGED_LIST_PAGE_SIZE
  } from "@nucleum/datafn/paged-list.store";
  import { resolveHostVisibility } from "@nucleum/shell/rightPanel/right-panel-visibility";
  import {
    canReadLaterPages,
    signalWhileVisible,
    subscribeToChanges,
    untilVisible
  } from "@nucleum/shell/topNav/contextZone/visible-signal";

  let {
    resource,
    accessPoint = ResourceAccessPoint.LIBRARY,
    accessPointState = ResourceAccessPointState.DEFAULT,
    arrangement: arrangementProp = null,
    isConstrainedWidth = $view.isConstrainedWidth,
    subType = undefined,
    onSubTypeChange = undefined
  }: {
    resource: Resource;
    accessPoint?: ResourceAccessPoint;
    accessPointState?: ResourceAccessPointState;
    arrangement?: Arrangement | null;
    isConstrainedWidth?: boolean;
    subType?: string;
    onSubTypeChange?: (subType: string) => void;
  } = $props();

  const isVisible = resolveHostVisibility();
  const isCatchingUp = writable(false);
  const canReadPages = canReadLaterPages(isVisible, isCatchingUp);
  let arrangement = $state<Arrangement | null>(arrangementProp);
  let searchQuery = $state("");
  let isStarFilterSelected = $state(false);
  let isArchivedFilterSelected = $state(false);
  let data = $state<any[]>([]);
  let starredData = $state<any[]>([]);
  let searchType = $state<SearchType>(SearchType.FULL_TEXT);
  let selectedSubType = $state<SubType>(
    untrack(() => subType ?? LIBRARY_DEFAULT_SUBTYPE) as SubType
  );
  let isRefreshing = $state(true);
  let totalCountAfterFilter = $state(0);
  let isRefreshingTotalCount = $state(false);
  let refreshResetTimeout: any;
  let searchInputRef: InlineSearchBar;
  let isRefineShown = $state(false);
  let abortController: AbortController | null = null;
  let isInSelectionMode = $state(false);
  let bulkEditChangeUnsub: (() => void) | undefined;
  let searchRefreshRunId = 0;
  let activeSearchSignature = $state("");
  let resolvedSearchSignature = $state("");
  let loadMoreMarker = $state<HTMLDivElement | undefined>(undefined);
  let isLoadMoreVisible = $state(false);
  let isSearchOutdated = false;
  let isSearchPageDue = false;
  let directCopy = $state.raw<{ resource: Resource; runtime: NucleumDatafnRuntime }>();
  let refreshedCount = $state.raw<{ query: typeof listQuery; count: number }>();

  const {
    queryLibraryRecords,
    normalizeLibraryRecords,
    resolveQueryMetadata,
    resolveSearchFields,
    resolveSort,
    resolveExpandedSelect,
    isGenericSubType,
    resolveFilters,
    resolveBaseFilters,
    queryLibraryRecordCount,
    resolveCountQuery,
    resolveSelectedSubType,
    resolveLibraryQuery
  } = createLibraryQuery({
    get resource() {
      return resource;
    },
    get signalResource() {
      return signalResource;
    },
    get selectedSubType() {
      return selectedSubType;
    },
    get isArchivedFilterSelected() {
      return isArchivedFilterSelected;
    },
    get isStarFilterSelected() {
      return isStarFilterSelected;
    },
    get isConstrainedWidth() {
      return isConstrainedWidth;
    },
    get searchQuery() {
      return searchQuery;
    }
  });

  const isSearchActive = $derived(Boolean(searchQuery.trim()));
  const currentSearchSignature = $derived(resolveSearchSignature());
  const isSearchResultPending = $derived(
    isSearchActive && resolvedSearchSignature !== currentSearchSignature
  );
  const signalResource = $derived(
    resource === Resource.relation ? Resource.linkTag : resource
  );
  const signalFilters = $derived.by(() => resolveFilters());
  const listQuery = $derived.by(() =>
    resolveLibraryQuery({
      filters: signalFilters,
      subType: resolveSelectedSubType()
    })
  );
  const listRequest = $derived.by(() => ({
    select: resolveExpandedSelect(listQuery.resource),
    filters: listQuery.filters,
    metadata: resolveQueryMetadata(),
    sort: [...resolveSort(listQuery.resource), "id"]
  }));
  /** Resources whose changes re-run the list, and a search of it. */
  const readResources = $derived(
    resolveLibraryReadResources(listQuery.resource)
  );
  const recordStore = $derived.by(() => {
    const { resource } = listQuery;
    const request = listRequest;
    return toSvelteStore(
      signalWhileVisible(
        () =>
          datafn.table(resource).signal({
            ...request,
            limit: PAGED_LIST_PAGE_SIZE
          }),
        {
          isVisible,
          resources: readResources,
          isCatchingUp
        }
      ),
      { initialData: [] as any[] }
    );
  });
  /** Later pages of the current list query; a new query starts a fresh pager. */
  const recordPager = $derived.by(() => {
    const table = datafn.table(listQuery.resource);
    const request = listRequest;
    return createPagedListStore<any>({
      canRead: canReadPages,
      fetchPage: async ({ offset, limit }) => {
        const result = await table.query({
          ...request,
          limit,
          offset
        } as any);
        return result.data ?? [];
      }
    });
  });
  /**
   * The later pages are re-read once the first page is up to date, so a list
   * that catches up on return reads each of them once.
   * After a direct-cloud copy, query the first page again on any live update.
   * A live signal can still publish a response from before the commit.
   */
  $effect(() => {
    if (isCustom || $isCatchingUp) return;
    const page = $recordStore.data ?? [];
    const pager = recordPager;
    const query = listQuery;
    const runtime = $datafnRuntime;
    if (!directCopy || directCopy.runtime !== runtime || directCopy.resource !== query.resource) {
      pager.setFirstPage(page);
      return;
    }
    if (!$isVisible) return;

    const controller = new AbortController();
    const { signal } = controller;
    const request = listRequest;
    const subType = resolveSelectedSubType();
    void Promise.all([
      datafn.table(query.resource).query({ ...request, limit: PAGED_LIST_PAGE_SIZE, signal }).then((result) => {
        if (!signal.aborted && runtime === $datafnRuntime) pager.setFirstPage(result.data ?? []);
      }),
      queryLibraryRecordCount({ filters: query.filters, subType, signal }).then((count) => {
        if (!signal.aborted && runtime === $datafnRuntime && count !== undefined) refreshedCount = { query, count };
      })
    ]).catch((error) => {
      if (!signal.aborted) logger.error({ at: "LibraryRecordsPane - refresh after copy", error });
    });
    return () => controller.abort();
  });
  const pagedRecords = $derived(
    $isCatchingUp
      ? mergePagedRecords($recordStore.data ?? [], $recordPager.items)
      : $recordPager.items
  );
  /**
   * Loads the next page while the load-more marker is on screen, once the
   * first page and any page in flight have finished loading and more may
   * exist. The observer reports only changes, so a page that leaves the
   * marker on screen would otherwise stall the list. The check runs after
   * the next layout, so a page that just pushed the marker off screen
   * doesn't trigger another load before the observer reports it.
   */
  $effect(() => {
    if (
      !isLoadMoreVisible ||
      !$isVisible ||
      isCustom ||
      isSearchActive ||
      $recordStore.loading ||
      $recordPager.isLoading ||
      !$recordPager.hasMore ||
      displayedData.length === 0 ||
      displayedData.length >= displayedTotalCount
    ) {
      return;
    }
    const pager = recordPager;
    const frame = requestAnimationFrame(() => {
      if (pager === recordPager && isLoadMoreMarkerOnScreen()) {
        refresh(true);
      }
    });
    return () => cancelAnimationFrame(frame);
  });

  /** Whether the load-more marker is within the observer's 100px margin of the viewport. */
  function isLoadMoreMarkerOnScreen() {
    const rect = loadMoreMarker?.getBoundingClientRect();
    return Boolean(
      rect && rect.top < window.innerHeight + 100 && rect.bottom > -100
    );
  }
  const starredStore = $derived.by(() => {
    const { resource } = listQuery;
    if (!canStarLibraryResource(resource))
      return readable({ data: [] as any[] });
    const query = {
      select: resolveExpandedSelect(resource),
      filters: { ...listQuery.filters, isStarred: true },
      metadata: resolveQueryMetadata(),
      sort: resolveSort(resource)
    };
    return toSvelteStore(
      signalWhileVisible(() => datafn.table(resource).signal(query), {
        isVisible,
        resources: readResources
      }),
      { initialData: [] as any[] }
    );
  });
  const countQuery = $derived.by(() => listQuery);
  /** Counted by DataFn (count: true) rather than by downloading every row. */
  const countStore = $derived.by(() => {
    const { resource } = countQuery;
    const query = resolveCountQuery(countQuery.filters);
    return toSvelteStore(
      signalWhileVisible(
        () =>
          datafn.resourceCountsSignal(
            {
              resources: [resource],
              queriesByResource: {
                [resource]: query
              }
            },
            datafnHeavyComputedSignalOptions
          ),
        { isVisible, resources: [resource] }
      ),
      { initialData: {} as Record<string, number> }
    );
  });
  const displayedData = $derived(
    isSearchActive
      ? isSearchResultPending
        ? []
        : data
      : normalizeLibraryRecords(pagedRecords)
  );
  const displayedStarredData = $derived(
    isSearchActive
      ? isSearchResultPending
        ? []
        : starredData
      : normalizeLibraryRecords($starredStore.data ?? [])
  );
  const displayedTotalCount = $derived(
    isSearchActive
      ? isSearchResultPending
        ? 0
        : totalCountAfterFilter
      : refreshedCount && refreshedCount.query === countQuery && directCopy?.runtime === $datafnRuntime
        ? refreshedCount.count
        : ($countStore.data?.[countQuery.resource] ?? 0)
  );
  const displayedIsInitialLoading = $derived(
    isSearchActive
      ? isRefreshing || isSearchResultPending
      : $recordStore.loading && ($recordStore.data ?? []).length === 0
  );
  const displayedIsRefreshingTotalCount = $derived(
    isSearchActive
      ? isRefreshingTotalCount
      : $countStore.loading || $countStore.refreshing
  );
  const isShowingSeparateStarredSection = $derived(
    isConstrainedWidth &&
      !searchQuery &&
      !isStarFilterSelected &&
      !isArchivedFilterSelected &&
      selectedSubType !== "starred" &&
      displayedStarredData &&
      displayedStarredData.length > 0
  );

  let multiSelectContext = $derived({
    resource,
    accessPoint
  });

  $effect(() => {
    const signature = currentSearchSignature;
    if (isSearchActive) {
      if (signature !== activeSearchSignature) {
        activeSearchSignature = signature;
        resolvedSearchSignature = "";
        data = [];
        starredData = [];
        totalCountAfterFilter = 0;
        isRefreshing = true;
        isRefreshingTotalCount = false;
      }
    } else if (activeSearchSignature || resolvedSearchSignature) {
      activeSearchSignature = "";
      resolvedSearchSignature = "";
      data = [];
      starredData = [];
      totalCountAfterFilter = 0;
      isRefreshing = false;
      isRefreshingTotalCount = false;
      abortController?.abort();
    }
  });

  $effect(() => {
    if (bulkEditStore.matchesContext(multiSelectContext)) {
      resolveBulkEditorInstance();
    }
  });

  let isCustom = $derived(isCustomLibrary(resource));
  let hasChildren = $derived(
    [Resource.node, Resource.objective].includes(resource)
  );
  const presentation = $derived({
    resource,
    selectedSubType,
    displayedCount: displayedData.length,
    isStarFilterSelected,
    searchQuery,
    hasChildren
  });
  const footerMessage = $derived(
    resolveLibraryFooterMessage(displayedData, displayedTotalCount, presentation)
  );
  const emptyStateMessage = $derived(
    resolveLibraryEmptyStateMessage(presentation)
  );
  const resolvedArrangement = $derived(
    resolveLibraryArrangement({
      arrangement,
      isConstrainedWidth: $view.isConstrainedWidth,
      resource
    })
  );

  let pageSub: any;
  onMount(async () => {
    bulkEditChangeUnsub = bulkEditStore.count.subscribe((count) => {
      if (count === 0) {
        isInSelectionMode = false;
        return;
      }
      if (bulkEditStore.matchesContext(multiSelectContext)) {
        resolveBulkEditorInstance();
      }
    });
    if (isCustom) return;
    abortController = new AbortController();
    pageSub = page.subscribe(async (p) => {
      let isRefreshNeeded = false;
      if (p.url.searchParams.get(AppSearchParam.STARRED)) {
        isRefreshNeeded = !isStarFilterSelected;
        isStarFilterSelected = true;
      } else if (isStarFilterSelected) {
        isStarFilterSelected = false;
        isRefreshNeeded = true;
      }

      if (p.url.searchParams.get(AppSearchParam.ARCHIVED)) {
        isRefreshNeeded ||= !isArchivedFilterSelected;
        isArchivedFilterSelected = true;
      } else if (isArchivedFilterSelected) {
        isArchivedFilterSelected = false;
        isRefreshNeeded = true;
      }
      if (isRefreshNeeded) await refresh();
    });
  });

  onDestroy(() => {
    if (pageSub) pageSub();
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
    if (refreshResetTimeout) {
      clearTimeout(refreshResetTimeout);
    }
    debouncedSearch.cancel();
    if (bulkEditChangeUnsub) bulkEditChangeUnsub();
    if (bulkEditStore.matchesContext(multiSelectContext)) {
      bulkEditStore.clear();
    }
  });

  function resolveBulkEditSubContext() {
    return (
      selectedSubType +
      (isStarFilterSelected ? "starred" : "") +
      (isArchivedFilterSelected ? "archived" : "")
    );
  }

  function resolveBulkEditorInstance() {
    bulkEditStore.activate(multiSelectContext, {
      onAction: onBulkAction,
      onSelectAll: onSelectAll,
      subContext: resolveBulkEditSubContext()
    });
  }

  function onSelectAll() {
    const visibleData = isShowingSeparateStarredSection
      ? [...displayedStarredData, ...displayedData]
      : displayedData;
    return [...new Set(visibleData.map((x) => x.id))];
  }

  async function onBulkAction(
    ids: IRecordId[],
    action: string,
    actionData?: unknown
  ) {
    try {
      const editor = new BulkEditor(resource, bulkEditStore);
      await editor.run(action, actionData);
    } catch (e) {
      toasts.error("Failed to perform bulk action");
    }
  }

  /**
   * Runs a search that came due while the list was covered. It also covers the
   * changes a delayed search still waits for, unless it only adds a page.
   */
  $effect(() => {
    if (!$isVisible || (!isSearchOutdated && !isSearchPageDue)) return;
    const isNextPageOnly = !isSearchOutdated;
    untrack(() => {
      if (!isSearchActive) return;
      if (!isNextPageOnly) debouncedSearch.cancel();
      refresh(isNextPageOnly, true);
    });
    isSearchOutdated = false;
    isSearchPageDue = false;
  });

  /**
   * Reloads the list, or loads its next page. A search waits while the list is
   * covered. With `isInPlace` it keeps its results on screen until the new
   * ones arrive: as many as it shows, and the next page if that is due too.
   */
  async function refresh(isPagination?: boolean, isInPlace = false) {
    if (isCustom) return;
    if (!isSearchActive) {
      if (isPagination) recordPager.loadMore();
      else recordPager.reset();
      return;
    }
    if (!$isVisible) {
      if (isPagination) isSearchPageDue = true;
      else isSearchOutdated = true;
      return;
    }

    if (abortController) {
      abortController.abort();
    }
    abortController = new AbortController();
    const signal = abortController.signal;
    const runId = ++searchRefreshRunId;
    const requestedSearchQuery = searchQuery.trim();
    const requestedSearchSignature =
      resolveSearchSignature(requestedSearchQuery);

    logger.log({
      at: "LibraryRecordsPane - refresh",
      isPagination,
      resource,
      selectedSubType
    });
    const refreshTimerLabel = `LibraryRecordsPane - refresh ${runId}`;
    console.time(refreshTimerLabel);
    if (!availableResources.has(resource)) {
      data = [];
      resolvedSearchSignature = requestedSearchSignature;
      return;
    }
    if (isPagination !== true && !isInPlace) {
      isRefreshing = true;
      data = [];
    }
    try {
      const filters = resolveFilters();
      const newData = await queryLibraryRecords({
        filters,
        searchQuery: requestedSearchQuery,
        limit:
          isInPlace && !isPagination
            ? Math.max(50, data.length + (isSearchPageDue ? 50 : 0))
            : 50,
        offset: isPagination ? data.length : 0,
        signal
      });
      if (!isLatestSearchRequest(runId, requestedSearchSignature, signal)) {
        return;
      }
      if (isPagination)
        data = [...data, ...newData]?.filter(removeDuplicatesFilter);
      else data = [...newData];
      resolvedSearchSignature = requestedSearchSignature;
      if (isConstrainedWidth && !requestedSearchQuery) {
        starredData = await queryLibraryRecords({
          filters: {
            ...filters,
            isStarred: true
          },
          signal
        });
        if (!isLatestSearchRequest(runId, requestedSearchSignature, signal)) {
          return;
        }
      }
      clearTimeout(refreshResetTimeout);
      refreshResetTimeout = setTimeout(() => {
        if (isLatestSearchRequest(runId, requestedSearchSignature, signal)) {
          isRefreshing = false;
        }
      }, 1);
      await _refreshFilteredRecordsTotalCount(filters, {
        runId,
        searchSignature: requestedSearchSignature,
        signal
      });
      console.timeEnd(refreshTimerLabel);
    } catch (e) {
      isRefreshing = false;
      if (runId === searchRefreshRunId) isRefreshingTotalCount = false;
      if (e instanceof Error && e.message === "Operation aborted") {
        logger.log({ at: "Library - refresh - aborted", e });
      } else {
        logger.error({ at: "Library - refresh", e });
      }
    }
  }

  function resolveSearchSignature(query: string = searchQuery.trim()) {
    return JSON.stringify({
      query,
      resource,
      selectedSubType,
      isStarFilterSelected,
      isArchivedFilterSelected
    });
  }

  function isLatestSearchRequest(
    runId: number,
    searchSignature: string,
    signal?: AbortSignal
  ) {
    return (
      !signal?.aborted &&
      runId === searchRefreshRunId &&
      searchSignature === currentSearchSignature
    );
  }

  async function _refreshFilteredRecordsTotalCount(
    filters: any,
    request?: {
      runId: number;
      searchSignature: string;
      signal?: AbortSignal;
    }
  ) {
    try {
      const signal = request?.signal ?? abortController?.signal;
      if (signal?.aborted) {
        return;
      }

      /** Waits while the list is covered; a newer or due search counts itself. */
      const isCountWanted = async () => {
        await untilVisible(isVisible, signal);
        return (
          !isSearchOutdated &&
          (!request ||
            isLatestSearchRequest(
              request.runId,
              request.searchSignature,
              request.signal
            ))
        );
      };
      isRefreshingTotalCount = true;
      if (!(await isCountWanted())) return;
      const nextTotalCount = await queryLibraryRecordCount({
        filters,
        subType: !isGenericSubType()
          ? (selectedSubType.toUpperCase() as NodeType | CollectionType)
          : undefined,
        signal,
        canCountRows: isCountWanted
      });
      if (nextTotalCount === undefined) return;
      if (
        request &&
        !isLatestSearchRequest(
          request.runId,
          request.searchSignature,
          request.signal
        )
      ) {
        return;
      }
      totalCountAfterFilter = nextTotalCount;
      isRefreshingTotalCount = false;
    } catch (e) {
      if (e instanceof Error && e.message === "Operation aborted") {
        logger.log({ at: "Library - refreshTotalCounts - aborted", e });
      } else {
        logger.error({ at: "Library - refreshTotalCounts", e });
      }
      isRefreshingTotalCount = false;
    }
  }

  const debouncedSearch = debouncer(refresh, 500);

  $effect(() => {
    if (isCustom) return;
    return subscribeToDirectCopyCommits((copy) => {
      if (copy.runtime !== $datafnRuntime || copy.resource !== listQuery.resource) return;
      directCopy = copy;
      if (isSearchActive) {
        debouncedSearch.cancel();
        void refresh(false, true);
      }
    });
  });

  /** Several changes in a row share one search. */
  $effect(() => {
    if (isCustom) return;
    return subscribeToChanges(readResources, () => {
      if (!isSearchActive) return;
      if ($isVisible) debouncedSearch(false, true);
      else refresh(false, true);
    });
  });

  $effect(() => {
    if (!subType) return;
    const nextSubType = subType as SubType;
    if (untrack(() => selectedSubType) === nextSubType) return;
    selectedSubType = nextSubType;
    if (!isCustom) untrack(() => refresh());
  });

  function onSearchParamsChange(params: SubTypeSwitcherParams) {
    routeSubTypeSwitcherParams(
      params,
      (nextSubType) => {
        if (onSubTypeChange) {
          onSubTypeChange(nextSubType);
          return;
        }
        selectedSubType = nextSubType as SubType;
        refresh();
      },
      (rest) => navigation.toggleSearchParam(rest)
    );
  }

</script>

{#if isCustom}
  {#if resource === Resource.relation}
    <LinkTagsControlPanel {accessPoint} />
  {:else if resource === Resource.task}
    <TaskLibrary {accessPoint} {subType} {onSubTypeChange} />
  {/if}
{:else}
  {#if isConstrainedWidth}
    <div class="flex items-center w-full gap-2 px-2 h-12 min-h-12">
      <InlineSearchBar
        bind:this={searchInputRef}
        bind:query={searchQuery}
        padding="px-2"
        onSearch={() => refresh()}
        placeholder={"Search " + resource + "s"}
        testId={"search-" + resource + "s"}
        style={InputStyle.FILLED}
      >
        <Toggle
          bind:on={isRefineShown}
          icon="sliders-horizontal"
          tooltip="Settings & filters"
          size={Size.lg}
          bgSize={Size.sm}
        />
      </InlineSearchBar>
    </div>
    {#if isRefineShown}
      <div
        class="flex flex-col gap-4 mx-3 p-3 bg-bgs2 rounded-md"
        in:fly={{ y: -20, duration: 300 }}
      >
        <!-- <div class="flex gap-4 items-center">
            <Button
              icon="funnel"
              style={ButtonStyle.OUTLINED}
              size={Size.sm}
              label="Filters"
              isPreventMinWidth={true}
            />
            <Button
              icon="bars-center-left"
              style={ButtonStyle.OUTLINED}
              size={Size.sm}
              label="Sort"
              isPreventMinWidth={true}
            />
          </div> -->

        <DropDown
          label={{
            label: "Arrangement",
            orientation: Orientation.Horizontal
          }}
          items={[
            {
              label: "List",
              icon: "list",
              value: Arrangement.LIST
            },
            {
              label: "Grid",
              icon: "grid",
              value: Arrangement.GRID
            }
          ]}
          width="w-40"
          isDisableSearch={true}
          size={Size.sm}
          value={arrangement ?? undefined}
          onSelect={(e) => {
            if (!e?.detail) return;
            const newArrangement = e.detail;
            uiState.setResourceState(
              resource,
              ResourceAccessPoint.BROWSER,
              UIState.arrangement,
              newArrangement
            );
            arrangement = newArrangement;
          }}
        />

        <SwitchInput
          bind:checked={isArchivedFilterSelected}
          isExpanded={true}
          label={{ label: "Show archived items only" }}
          onChange={() => refresh()}
        />
      </div>
    {/if}
  {:else}
    <LibrarySearchBox
      {selectedSubType}
      {searchType}
      {resource}
      bind:searchQuery
      onRefresh={debouncedSearch}
      onSemanticSearch={(e) => {
        searchType = e.detail ? SearchType.SEMANTIC : SearchType.FULL_TEXT;
        refresh();
      }}
    />
    <LibrarySubTypeSwitcher
      options={resolveLibrarySubTypeOptions(resource)}
      {onSearchParamsChange}
      {resource}
      {isConstrainedWidth}
      {accessPoint}
      {selectedSubType}
    />
  {/if}
  <div
    class="flex flex-col gap-4 px-4 overflow-auto-scrollbar grow"
    data-testid="resource-records-container"
    id="records-container"
  >
    <InlineSyncingFeedback {resource} />
    {#if isShowingSeparateStarredSection}
      <div class="flex flex-col gap-2">
        <Text content="Starred" style={TextStyle.SECTION_HEADING} />
        <Records
          data={displayedStarredData}
          {accessPoint}
          {accessPointState}
          {resource}
          isOpenInPlace={accessPoint !== ResourceAccessPoint.LIBRARY &&
            !$view.isConstrainedWidth}
          size={$view.isConstrainedWidth ||
          accessPoint === ResourceAccessPoint.BROWSER
            ? Size.sm
            : Size.md}
          arrangement={resolvedArrangement}
        />
        {#if displayedData.length > 0}
          <div class="mt-4 -mb-2">
            <Text content="Other" style={TextStyle.SECTION_HEADING} />
          </div>
        {/if}
      </div>
    {/if}
    {#if displayedIsInitialLoading}
      <LibraryLoadingPulse {isConstrainedWidth} {arrangement} />
    {:else if displayedData && displayedData.length > 0}
      <div
        use:dragSelection={{
          selectableSelector: "div[id^='thumbnail-']",
          containerId: "records-container",
          onSelectionChange: (elements, ids) => {
            resolveBulkEditorInstance();
            if (!ids || ids.length === 0) {
              bulkEditStore.reset();
              isInSelectionMode = false;
              return;
            }
            const state = bulkEditStore.getState();
            if (isInSelectionMode) {
              bulkEditStore.select([
                ...new Set([...state.selectedIds, ...ids])
              ]);
            } else {
              isInSelectionMode = true;
              bulkEditStore.select(ids);
            }
            isInSelectionMode = bulkEditStore.getState().selectedIds.length > 0;
          }
        }}
      >
        <Records
          data={displayedData}
          {accessPoint}
          {accessPointState}
          {resource}
          isOpenInPlace={accessPoint !== ResourceAccessPoint.LIBRARY &&
            !$view.isConstrainedWidth}
          size={$view.isConstrainedWidth ||
          accessPoint === ResourceAccessPoint.BROWSER
            ? Size.sm
            : Size.md}
          isShowLoadingPulseAtTheEnd={displayedData.length <
            displayedTotalCount &&
            $recordPager.hasMore &&
            !searchQuery}
          arrangement={resolvedArrangement}
        />
      </div>
      <div
        bind:this={loadMoreMarker}
        class="flex w-full justify-center text-b2 text-fgs3"
        use:intersection={{
          rootMargin: "100px",
          callback: () => {
            isLoadMoreVisible = true;
            if (
              isSearchActive &&
              displayedData.length > 0 &&
              displayedData.length < displayedTotalCount
            ) {
              refresh(true);
            }
          },
          onLeave: () => {
            isLoadMoreVisible = false;
          }
        }}
      >
        {#if displayedIsRefreshingTotalCount}
          <Icon icon="svg-spinners:3-dots-fade" />
        {:else if !isConstrainedWidth}
          {footerMessage ?? ""}
        {/if}
      </div>
      <ScrollViewBottomSpacer />
    {:else if displayedData.length === 0 && ((displayedStarredData && displayedStarredData.length === 0) || !displayedStarredData || searchQuery)}
      <EmptyStatusView
        size={Size.lg}
        {...emptyStateMessage}
        isSearchContext={true}
        actionText={resource === Resource.node &&
        $context.embed !== Embed.HANDSET
          ? "Install chrome extension"
          : resource !== Resource.node
            ? "Create new " + resource
            : undefined}
        onclick={() => {
          if (resource === Resource.node) {
            navigation.openLink(
              $appStore.appData?.urls?.chromeExtension ?? "https://memotron.app"
            );
          } else {
            requireCommandHost().runAction(
              resourceAction(resource, ResourceActionType.CREATE)
            );
          }
        }}
      />
    {/if}
  </div>
{/if}
