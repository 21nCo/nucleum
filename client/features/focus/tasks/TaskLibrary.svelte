<script lang="ts">
  import { fromAction } from "svelte/attachments";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import { resolveTaskSubTypesForSwitcher } from "./task.utils";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
  import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
  import { onDestroy, onMount, untrack } from "svelte";
  import { BulkEditor } from "@nucleum/features/records/bulk-editor";
  import {
    TaskDueDateFilter,
    TaskSubTypeForSwitcher,
    type ITaskThumb
  } from "@nucleum/features/focus/tasks/task.type";
  import { isValidArray } from "@21n/shared-utils/obj.utils";
  import TaskRecords from "@nucleum/features/focus/tasks/TaskRecords.svelte";
  import { type IRecordId } from "@nucleum/schema/legacy/data.type";
  import InlineSearchBar from "@21n/ui/elements/InlineSearchBar.svelte";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import { page } from "$app/stores";
  import type { TaskLibrarySubType as SubType } from "./task.type";
  import LibrarySubTypeSwitcher from "@nucleum/features/records/ResourceSubtypeSwitcher.svelte";
  import ScrollViewBottomSpacer from "@21n/ui/compositions/scrollView/ScrollViewBottomSpacer.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import { activeResourceFilter, archivedResourceFilter } from "@nucleum/datafn/resource-filters";
  import Toggle from "@21n/ui/elements/toggle/Toggle.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import DatePickerRow from "@21n/ui/elements/datetime/DatePickerRow.svelte";
  import CalendarRangePopover from "@21n/ui/elements/datetime/absolute/CalendarRangePopover.svelte";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { popover } from "@21n/ui/actions/popover.action";
  import { compareDates, isSameDay } from "@21n/shared-utils/datetime/date-arithmetic";
  import { parseAndFormatDate } from "@21n/shared-utils/datetime/date-formatting";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import {
    removeDuplicatesFilter,
    resourceAction
  } from "@nucleum/datafn/resource.utils";
  import { ButtonVariant, ButtonStyle } from "@21n/ui/elements/button/button.type";

  import { generateMiniRandomId } from "@21n/shared-utils/crypto.utils";
  import { bulkEditStore } from "@nucleum/shared-state/resources/bulkedit.store";
  import view from "@21n/ui/environment/view.store";
  import InlineSyncingFeedback from "@nucleum/shell/sync/InlineSyncingFeedback.svelte";
  import { fly } from "svelte/transition";
  import SwitchInput from "@21n/ui/elements/toggle/SwitchInput.svelte";
  import OptionSelector from "@21n/ui/elements/select/OptionSelector.svelte";
  import {
    createTaskNumberFieldNormalizer,
    resolveTaskDueDateFilters,
    resolveTaskWithoutDueDateFilter,
    resolveTaskWithoutObjectiveFilter
  } from "@nucleum/features/focus/tasks/task.utils";
  import { OptionSelectorStyle } from "@21n/ui/elements/select/select.type";

  import { intersection } from "@21n/ui/actions/intersection.action";
  import { resolveUnixTimestamp } from "@21n/shared-utils/time.utils";
  import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
  import {
    routeSubTypeSwitcherParams,
    type SubTypeSwitcherParams
  } from "@nucleum/features/records/subtype-switcher-params";
  import { dragSelection } from "@21n/ui/actions/dragSelection.action";
  import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
  import { UIState, UIStateScope } from "@nucleum/shared-state/preferences/ui-state/uiState.type";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import { toSvelteStore } from "@datafn/svelte";
  import { time } from "@datafn/client";
  import { PointronAction } from "@nucleum/client/config/focus-action.enum";
  import { generateResourceId } from "@nucleum/datafn/id.utils";
  import {
    createPagedListStore,
    mergePagedRecords,
    PAGED_LIST_PAGE_SIZE
  } from "@nucleum/datafn/paged-list.store";
  import { writable } from "svelte/store";
  import { resolveHostVisibility } from "@nucleum/shell/rightPanel/right-panel-visibility";
  import {
    canReadLaterPages,
    signalWhileVisible,
    subscribeToChanges
  } from "@nucleum/shell/topNav/contextZone/visible-signal";

  let {
    objectiveId = undefined,
    collectionId = undefined,
    accessPoint = undefined,
    parentBgIndex = 1,
    isPreventAddNew = false,
    subType = undefined,
    onSubTypeChange = undefined
  }: {
    objectiveId?: IRecordId | undefined;
    collectionId?: IRecordId | undefined;
    accessPoint?: ResourceAccessPoint | undefined;
    parentBgIndex?: number;
    isPreventAddNew?: boolean;
    subType?: string;
    onSubTypeChange?: (subType: string) => void;
  } = $props();

  const isVisible = resolveHostVisibility();
  const isCatchingUp = writable(false);
  const canReadPages = canReadLaterPages(isVisible, isCatchingUp);
  const instance = generateMiniRandomId();
  let tasks = $state<ITaskThumb[]>([]);
  let isLoadMoreVisible = $state(false);
  let loadMoreMarker = $state<HTMLDivElement | undefined>(undefined);
  let searchQuery = $state("");
  let searchInputRef = $state<InlineSearchBar | undefined>(undefined);
  let isArchivedFilterSelected = $state(false);
  let isHideObjectiveTasksFilterSelected = $state(false);
  let dueDateFilter = $state<TaskDueDateFilter>(TaskDueDateFilter.ALL);
  let isFiltersExpanded = $state(false);
  let selectedSubType = $state<SubType>("all");
  let selectedDate = $state(new Date());
  let viewDate = $state(new Date());
  let lastSelectableTaskIds = $state<IRecordId[]>([]);
  let taskRecordsRef = $state<TaskRecords | undefined>(undefined);
  let dateSelectionPopoverRef = $state<HTMLButtonElement | undefined>(
    undefined
  );
  let isRefreshing = $state(false);
  let isInSelectionMode = $state(false);
  let isSearchOutdated = false;
  let isSearchPageDue = false;
  let runningSearches = 0;
  let lastSearch = 0;
  let isShowSearchBar = $state(false);
  let bulkEditChangeUnsub = $state<(() => void) | undefined>(undefined);
  const isSearchActive = $derived(Boolean(searchQuery.trim()));
  const signalQuery = $derived.by(() => resolveSignalQuery());
  const isPaged = $derived(
    selectedSubType !== TaskSubTypeForSwitcher.BY_MONTH &&
      selectedSubType !== TaskSubTypeForSwitcher.BY_DATE
  );
  const taskQuery = $derived.by(() => ({
    select: ["*", "objective.*"],
    filters: signalQuery.filters,
    metadata: resolveQueryMetadata(),
    sort: ["id"],
    ...(signalQuery.temporal ? { temporal: signalQuery.temporal } : {})
  }));
  /** Resources whose changes re-run the list, and an archived search. */
  const readResources = [Resource.task, Resource.objective];
  const taskStore = $derived.by(() => {
    const query = {
      ...taskQuery,
      limit: isPaged ? PAGED_LIST_PAGE_SIZE : undefined
    };
    return toSvelteStore(
      signalWhileVisible(() => datafn.task.signal(query), {
        isVisible,
        resources: readResources,
        isCatchingUp
      }),
      { initialData: [] as ITaskThumb[] }
    );
  });
  /** Later pages of the current query; a new query starts a fresh pager. */
  const taskPager = $derived.by(() => {
    const query = taskQuery;
    return createPagedListStore<ITaskThumb>({
      canRead: canReadPages,
      fetchPage: async ({ offset, limit }) => {
        const result = await datafn.task.query({ ...query, limit, offset });
        return (result.data ?? []) as ITaskThumb[];
      }
    });
  });
  /**
   * The later pages are re-read once the first page is up to date, so a list
   * that catches up on return reads each of them once.
   */
  $effect(() => {
    if (!isPaged || $isCatchingUp) return;
    const records = ($taskStore.data ?? []) as ITaskThumb[];
    taskPager.setFirstPage(records);
  });
  const pagedTasks = $derived(
    $isCatchingUp
      ? mergePagedRecords(
          ($taskStore.data ?? []) as ITaskThumb[],
          $taskPager.items
        )
      : $taskPager.items
  );
  /**
   * Loads the next page while the load-more marker is on screen, once the
   * first page and any page in flight have finished loading and more may
   * exist. The check runs after the next layout, so a page that just pushed
   * the marker off screen doesn't trigger another load before the observer
   * reports it.
   */
  $effect(() => {
    if (
      !isLoadMoreVisible ||
      !$isVisible ||
      isSearchActive ||
      !isPaged ||
      $taskStore.loading ||
      $taskPager.isLoading ||
      !$taskPager.hasMore
    ) {
      return;
    }
    const pager = taskPager;
    const frame = requestAnimationFrame(() => {
      if (pager === taskPager && isLoadMoreMarkerOnScreen()) {
        refresh({ isPagination: true });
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

  const signalTasks = $derived.by(() =>
    normalizeTasks(
      isPaged ? pagedTasks : (($taskStore.data ?? []) as ITaskThumb[])
    )
  );
  const displayedTasks = $derived(isSearchActive ? tasks : signalTasks);
  const displayedIsRefreshing = $derived(
    isSearchActive ? isRefreshing : $taskStore.loading || $taskStore.refreshing
  );
  const multiSelectContext = $derived.by(() => ({
    resource: Resource.task,
    accessPoint: resolveAccessPoint(),
    accessPointId: resolveAccessPointId()
  }));

  function resolveBulkEditSubContext() {
    return selectedSubType + (isArchivedFilterSelected ? "archived" : "");
  }

  function resolveBulkEditorInstance() {
    bulkEditStore.activate(multiSelectContext, {
      onAction: onBulkAction,
      onSelectAll: onSelectAll,
      subContext: resolveBulkEditSubContext()
    });
  }

  $effect(() => {
    if (bulkEditStore.matchesContext(multiSelectContext)) {
      resolveBulkEditorInstance();
    }
  });

  function resolveFiltersExpandedState() {
    return (
      uiState.getState(UIState.taskLibraryFiltersExpanded, {
        scope: UIStateScope.DAP
      }) ?? false
    );
  }

  function resolveSelectedSubTypeState() {
    return (
      uiState.getState(UIState.taskLibrarySelectedSubType, {
        scope: UIStateScope.DAP
      }) ?? "all"
    );
  }

  function persistFiltersExpandedState() {
    uiState.setState(UIState.taskLibraryFiltersExpanded, isFiltersExpanded, {
      scope: UIStateScope.DAP
    });
  }

  function persistSelectedSubTypeState() {
    uiState.setState(UIState.taskLibrarySelectedSubType, selectedSubType, {
      scope: UIStateScope.DAP
    });
  }

  function selectSubType(value: string) {
    selectedSubType = (value as SubType) ?? "all";
    persistSelectedSubTypeState();
    selectedDate = new Date();
    viewDate = new Date();
  }

  function onSearchParamsChange(params: SubTypeSwitcherParams) {
    if (objectiveId) {
      navigation.toggleSearchParam(params);
      return;
    }
    routeSubTypeSwitcherParams(
      params,
      (nextSubType) => {
        if (onSubTypeChange) {
          onSubTypeChange(nextSubType);
          return;
        }
        selectSubType(nextSubType);
        refresh();
      },
      (rest) => navigation.toggleSearchParam(rest)
    );
  }

  $effect(() => {
    if (objectiveId || !subType) return;
    if (untrack(() => selectedSubType) === subType) return;
    untrack(() => {
      selectSubType(subType);
      refresh();
    });
  });

  onMount(() => {
    isFiltersExpanded = resolveFiltersExpandedState();
    selectedSubType = ((!objectiveId && subType) ||
      resolveSelectedSubTypeState()) as SubType;
    if (!objectiveId && subType) persistSelectedSubTypeState();

    bulkEditChangeUnsub = bulkEditStore.count.subscribe((count) => {
      if (count === 0) {
        isInSelectionMode = false;
        return;
      }
      if (bulkEditStore.matchesContext(multiSelectContext)) {
        bulkEditStore.activate(multiSelectContext, {
          onAction: onBulkAction,
          onSelectAll: onSelectAll,
          subContext: resolveBulkEditSubContext()
        });
      }
    });

    const pageSub = page.subscribe(async (p) => {
      const subResourceParam = objectiveId
        ? p.url.searchParams.get(`${instance}-${AppSearchParam.TYPE}`)
        : undefined;
      let isRefreshNeeded = false;
      if (subResourceParam && subResourceParam !== selectedSubType) {
        selectSubType(subResourceParam);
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

    const stopChanges = subscribeToChanges(readResources, () => {
      if (isArchivedFilterSelected && isSearchActive)
        refresh({ isInPlace: true });
    });

    return () => {
      pageSub();
      stopChanges();
      isSearchOutdated = false;
    };
  });

  onDestroy(() => {
    if (bulkEditChangeUnsub) bulkEditChangeUnsub();
    if (bulkEditStore.matchesContext(multiSelectContext)) {
      bulkEditStore.clear();
    }
  });

  /** Runs a search that came due while the list was covered. */
  $effect(() => {
    if (!$isVisible || (!isSearchOutdated && !isSearchPageDue)) return;
    const isPagination = !isSearchOutdated;
    isSearchOutdated = false;
    untrack(() => {
      if (isSearchActive) refresh({ isPagination, isInPlace: true });
      else isSearchPageDue = false;
    });
  });

  /**
   * Reloads the list, or loads its next page. A search waits while the list is
   * covered. With `isInPlace` it keeps its results until the new ones arrive:
   * as many as it shows, and the next page if that is due too. Such a search
   * runs after the ones in flight, so several changes share one, and yields to
   * a newer search.
   */
  async function refresh(params?: {
    isPagination?: boolean;
    scrollToDate?: boolean;
    isInPlace?: boolean;
  }) {
    if (!isSearchActive) {
      if (params?.isPagination) taskPager.loadMore();
      else taskPager.reset();
      if (params?.scrollToDate) scrollToDate();
      return;
    }
    if (!$isVisible) {
      if (params?.isPagination) isSearchPageDue = true;
      else isSearchOutdated = true;
      return;
    }
    const isReplay = Boolean(params?.isInPlace && !params.isPagination);
    if (isReplay && runningSearches > 0) {
      isSearchOutdated = true;
      return;
    }
    if (!params?.isPagination) {
      isSearchOutdated = false;
      lastSearch += 1;
    }
    const currentSearch = lastSearch;
    runningSearches += 1;
    try {
      const isKeepingResults = params?.isInPlace && tasks.length > 0;
      if (!params?.isPagination && !isKeepingResults) {
        isRefreshing = true;
        tasks = [];
      }
      const taskQuery = resolveFilters();
      const limit =
        selectedSubType !== TaskSubTypeForSwitcher.BY_MONTH &&
        selectedSubType !== TaskSubTypeForSwitcher.BY_DATE
          ? isKeepingResults && !params?.isPagination
            ? Math.max(50, tasks.length + (isSearchPageDue ? 50 : 0))
            : 50
          : undefined;
      isSearchPageDue = false;
      let result = await queryTasks({
        filters: taskQuery.filters,
        temporal: taskQuery.temporal,
        query: searchQuery,
        limit,
        offset: params?.isPagination ? tasks.length : undefined
      });
      if (isReplay && currentSearch !== lastSearch) return;
      if (isValidArray(result)) {
        result = normalizeTasks(result);
        if (params?.isPagination)
          tasks = [...tasks, ...result].filter(removeDuplicatesFilter);
        else tasks = [...result];
        lastSelectableTaskIds = tasks.map((x) => x.id);
      } else if (!params?.isPagination) {
        tasks = [];
        lastSelectableTaskIds = [];
      }
      isRefreshing = false;
      if (params?.scrollToDate) scrollToDate();
    } catch (e) {
      logger.error({ at: "TaskLibrary - refresh", e });
      if (isReplay && currentSearch !== lastSearch) return;
      isRefreshing = false;
      toasts.error("Failed to refresh tasks. Please try again.");
    } finally {
      runningSearches -= 1;
      if (isSearchOutdated && isSearchActive && $isVisible && !runningSearches)
        refresh({ isInPlace: true });
    }
  }

  /** Converts direct-mode numeric strings, keeping each row's copy across re-derives. */
  const normalizeTaskNumber = createTaskNumberFieldNormalizer();

  function normalizeTasks(records: ITaskThumb[]) {
    let result = records
      .map(normalizeTaskNumber)
      .filter(resolveStatusFilter());
    if (dueDateFilter === TaskDueDateFilter.OVERDUE) {
      result = result.filter((x: any) => {
        return (
          x.dateUnix && compareDates(new Date(x.dateUnix), new Date(), "<")
        );
      });
    }
    return result;
  }

  async function queryTasks(params: {
    filters: any;
    temporal?: ReturnType<typeof time.day>;
    query?: string;
    limit?: number;
    offset?: number;
  }) {
    if (params.query?.trim()) {
      const offset = params.offset ?? 0;
      const searchLimit = params.limit && offset + params.limit;
      const result = await datafn.search({
        query: params.query.trim(),
        resources: [Resource.task],
        fields: ["label"],
        filters: {
          [Resource.task]: params.filters
        },
        ...(params.temporal
          ? { temporalByResource: { [Resource.task]: params.temporal } }
          : {}),
        select: ["*", "objective.*"],
        limit: searchLimit,
        limitPerResource: searchLimit,
        source: "auto",
        prefix: true,
        fuzzy: 0.2
      });
      return (result.results?.map((entry: any) => entry.data) ?? [])
        .filter(resolveStatusFilter())
        .slice(offset, searchLimit);
    }
    const result = await datafn.task.query({
      select: ["*", "objective.*"],
      filters: params.filters,
      metadata: resolveQueryMetadata(),
      ...(params.temporal ? { temporal: params.temporal } : {}),
      limit: params.limit,
      offset: params.offset
    });
    return result.data ?? [];
  }

  function resolveBaseFilters() {
    return {
      isArchived: isArchivedFilterSelected ? true : undefined,
      objectiveId: isHideObjectiveTasksFilterSelected
        ? resolveTaskWithoutObjectiveFilter()
        : undefined,
      isChecked: dueDateFilter === TaskDueDateFilter.OVERDUE ? false : undefined
    };
  }

  function resolveStatusFilter() {
    return isArchivedFilterSelected
      ? archivedResourceFilter
      : activeResourceFilter;
  }

  function resolveQueryMetadata() {
    return isArchivedFilterSelected ? { includeArchived: true } : undefined;
  }

  function resolveSignalQuery() {
    const filters: any = resolveBaseFilters();
    if (objectiveId) {
      filters.objectiveId = objectiveId.toString();
    }
    if (selectedSubType === TaskSubTypeForSwitcher.BY_DATE) {
      return {
        filters,
        temporal: time.day("dateUnix", selectedDate)
      };
    }
    if (selectedSubType === TaskSubTypeForSwitcher.BY_MONTH) {
      return {
        filters,
        temporal: time.month("dateUnix", selectedDate)
      };
    }
    return { filters: { ...filters, dateUnix: resolveDateFilter() } };
  }

  function resolveFilters() {
    let filters: any = resolveBaseFilters();
    if (objectiveId) {
      filters = { ...filters, objectiveId: objectiveId.toString() };
    }
    if (selectedSubType === TaskSubTypeForSwitcher.BY_DATE) {
      return {
        filters,
        temporal: time.day("dateUnix", selectedDate)
      };
    }
    if (selectedSubType === TaskSubTypeForSwitcher.BY_MONTH) {
      return {
        filters,
        temporal: time.month("dateUnix", selectedDate)
      };
    }
    return { filters: { ...filters, dateUnix: resolveDateFilter() } };
  }

  function resolveDateFilter() {
    if (dueDateFilter === TaskDueDateFilter.ALL) return undefined;
    else if (dueDateFilter === TaskDueDateFilter.OVERDUE) {
      const dayStart = datafn.temporal.resolveBucketSync({
        value: new Date(),
        scale: "day",
        output: "unix-ms"
      });
      return {
        $gt: 0,
        $lt: typeof dayStart === "number" ? dayStart : Date.now()
      };
    } else if (dueDateFilter === TaskDueDateFilter.WITHOUT_DUE_DATE)
      return resolveTaskWithoutDueDateFilter();
  }

  function resolveAccessPoint() {
    if (accessPoint) return accessPoint;
    if (objectiveId) return ResourceAccessPoint.OBJECTIVE;
    else if (collectionId) return ResourceAccessPoint.COLLECTION;
    return ResourceAccessPoint.LIBRARY;
  }

  function hidePopover() {
    dateSelectionPopoverRef?.dispatchEvent(new CustomEvent("hide"));
  }

  function onDateSelectionChange(val: Date) {
    selectedDate = val;
    viewDate = selectedDate;
    refresh({ scrollToDate: true });
    hidePopover();
  }

  async function onAdd(e: any) {
    const label = e.detail;
    if (!label) return;
    try {
      const newTaskDate = resolveDateForNewTask();
      const now = new Date();
      const createdTask = {
        id: generateResourceId(Resource.task),
        label,
        dateUnix: newTaskDate ? resolveUnixTimestamp(newTaskDate) : 0,
        isChecked: false,
        objectiveId: objectiveId ?? "",
        createdAt: now,
        updatedAt: now
      };
      await datafn.task.mutate({
        operation: "insert",
        id: createdTask.id,
        record: createdTask,
        context: resourceAction(Resource.task, ResourceActionType.CREATE)
      });
      appStore.addToRecents({
        record: createdTask,
        type: Resource.task,
        timestamp: new Date()
      });
      if (isSearchActive) tasks = [...tasks, createdTask];
      toasts.success("Task created successfully.");
    } catch (error) {
      logger.error({ at: "TaskLibrary.onAdd", error });
      toasts.error("Failed to add task. Please try again.");
    }

    function resolveDateForNewTask() {
      if (selectedSubType === TaskSubTypeForSwitcher.BY_DATE)
        return selectedDate;
      else if (selectedSubType === TaskSubTypeForSwitcher.BY_MONTH)
        return new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
      return undefined;
    }
  }

  function resolveVisibleTaskIds() {
    if (typeof document === "undefined") return [];
    return Array.from(
      document.querySelectorAll<HTMLElement>(
        "#task-library div[id^='thumbnail-task:'][data-id]"
      )
    )
      .map((element) => element.dataset.id)
      .filter((id): id is IRecordId => !!id);
  }

  function onSelectAll() {
    const visibleTaskIds = resolveVisibleTaskIds();
    if (visibleTaskIds.length > 0) return visibleTaskIds;
    if (displayedTasks.length > 0) return displayedTasks.map((x) => x.id);
    if (displayedIsRefreshing) return lastSelectableTaskIds;
    return [];
  }

  async function onBulkAction(
    ids: IRecordId[],
    action: string,
    data?: unknown
  ) {
    try {
      const editor = new BulkEditor(Resource.task, bulkEditStore);
      await editor.run(action, data);
      refresh();
    } catch (e) {
      toasts.error("Failed to perform bulk action");
    }
  }

  function resolveAccessPointId() {
    if (objectiveId) return objectiveId.toString();
    else if (collectionId) return collectionId.toString();
    return undefined;
  }

  function scrollToDate() {
    try {
      setTimeout(() => {
        if (taskRecordsRef) taskRecordsRef.scrollToDate(selectedDate);
      }, 100);
    } catch (e) {
      logger.error({ at: "TaskLibrary.scrollToDate", e });
    }
  }
</script>

<div
  class={cn("flex flex-col w-full h-full gap-4", {
    "p-4": accessPoint === ResourceAccessPoint.LIBRARY,
    "px-4": accessPoint === ResourceAccessPoint.BROWSER
  })}
  data-testid="task-library"
  id="task-library"
  use:dragSelection={{
    selectableSelector: "div[id^='thumbnail-']",
    containerId: "task-library",
    onSelectionChange: (elements, ids) => {
      resolveBulkEditorInstance();
      if (!ids || ids.length === 0) {
        bulkEditStore.reset();
        isInSelectionMode = false;
        return;
      }
      const state = bulkEditStore.getState();
      if (isInSelectionMode) {
        bulkEditStore.select([...new Set([...state.selectedIds, ...ids])]);
      } else {
        isInSelectionMode = true;
        bulkEditStore.select(ids);
      }
      isInSelectionMode = bulkEditStore.getState().selectedIds.length > 0;
    }
  }}
>
  <LibrarySubTypeSwitcher
    options={resolveTaskSubTypesForSwitcher()}
    {onSearchParamsChange}
    resource={Resource.task}
    accessPoint={resolveAccessPoint()}
    {selectedSubType}
    subContext={objectiveId ? instance : undefined}
  >
    <Toggle bind:on={isShowSearchBar} icon="search" tooltip="Search" />
    {#if selectedSubType !== TaskSubTypeForSwitcher.BY_DATE || !objectiveId}
      <Toggle
        bind:on={isFiltersExpanded}
        icon="ph:sliders-light"
        tooltip="Filters and options"
        onChange={() => persistFiltersExpandedState()}
      />
    {/if}
    {#if !isPreventAddNew && ((!$view.isConstrainedWidth && accessPoint === ResourceAccessPoint.LIBRARY) || accessPoint === ResourceAccessPoint.OBJECTIVE)}
      <Button
        icon="plus"
        type={ButtonVariant.PRIMARY}
        style={ButtonStyle.OUTLINED}
        size={Size.md}
        isPreventMinWidth={true}
        onclick={() => {
          requireCommandHost().runAction(PointronAction.CREATE_TASK_INLINE, {
            componentParams: {
              date:
                selectedSubType === TaskSubTypeForSwitcher.BY_DATE ||
                selectedSubType === TaskSubTypeForSwitcher.BY_MONTH
                  ? selectedDate
                  : undefined,
              objectiveId: objectiveId,
              collectionId: collectionId
            }
          });
        }}
      />
    {/if}
  </LibrarySubTypeSwitcher>

  {#if isFiltersExpanded}
    <div
      class={cn("flex flex-col gap-4 bg-bgs2 rounded-md p-4", {
        "cw:mx-0 mx-4": accessPoint === ResourceAccessPoint.LIBRARY
      })}
      in:fly={{ y: -20, duration: 300 }}
    >
      {#if selectedSubType !== TaskSubTypeForSwitcher.BY_DATE}
        <OptionSelector
          options={resolveTaskDueDateFilters({
            isDatedContext: selectedSubType === TaskSubTypeForSwitcher.BY_MONTH
          })}
          labelProps={{ label: "Due date" }}
          selected={dueDateFilter}
          size={Size.sm}
          parentBgIndex={2}
          style={OptionSelectorStyle.TRAIN}
          onSelect={(event: CustomEvent<TaskDueDateFilter>) => {
            if (!event.detail) return;
            dueDateFilter = event.detail;
            refresh();
          }}
        />
      {/if}
      {#if !objectiveId}
        <SwitchInput
          bind:checked={isHideObjectiveTasksFilterSelected}
          isExpanded={true}
          label={{ label: "Hide tasks with an objective" }}
          onChange={() => refresh()}
        />
      {/if}
    </div>
  {/if}

  {#if selectedSubType === TaskSubTypeForSwitcher.BY_DATE || selectedSubType === TaskSubTypeForSwitcher.BY_MONTH}
    <div
      class={cn("flex border border-brs2 rounded-md", {
        "mx-4": accessPoint === ResourceAccessPoint.LIBRARY
      })}
    >
      <UnstyledButton
        type="button"
        class="w-32 flex items-center justify-center gap-2 text-b2 text-fgs2 font-medium tabular-nums h-full whitespace-nowrap cw:py-1 py-2 cw:px-2 px-4 rounded-l-md bg-bgs2 hover:bg-bgs3-striped border-r border-brs2"
        {@attach (node: HTMLButtonElement) => {
          dateSelectionPopoverRef = node;
          return () => {
            dateSelectionPopoverRef = undefined;
          };
        }}
        {@attach fromAction(popover, () => ({
          content: CalendarRangePopover,
          placement: Placement.BottomCenter,
          id: "date-picker-popover",
          isRenderAsModalForCW: true,
          componentProps: {
            isDatePickerMode: true,
            selectedDate: selectedDate,
            onDateChange: onDateSelectionChange
          }
        }))}
      >
        {selectedSubType === TaskSubTypeForSwitcher.BY_DATE &&
        isSameDay(viewDate, selectedDate)
          ? parseAndFormatDate(viewDate)
          : selectedSubType === TaskSubTypeForSwitcher.BY_DATE ||
              (selectedSubType === TaskSubTypeForSwitcher.BY_MONTH &&
                isSameDay(viewDate, selectedDate))
            ? parseAndFormatDate(viewDate, "mmm-yyyy")
            : parseAndFormatDate(viewDate, "yyyy")}
      </UnstyledButton>
      <div class="flex-grow h-full">
        <DatePickerRow
          isDateMode={selectedSubType === TaskSubTypeForSwitcher.BY_DATE}
          date={selectedDate}
          onPageChange={(
            event: CustomEvent<{ page: number; viewDate: Date }>
          ) => {
            viewDate = event.detail.viewDate;
          }}
          onChange={(event: CustomEvent<Date>) => {
            selectedDate = event.detail;
            viewDate = selectedDate;
            refresh({ scrollToDate: true });
          }}
        />
      </div>
    </div>
  {/if}
  {#if isShowSearchBar}
    <div class="flex gap-2 items-center" in:fly={{ y: -20, duration: 300 }}>
      <InlineSearchBar
        bind:this={searchInputRef}
        bind:query={searchQuery}
        onSearch={() => refresh()}
        padding={cn({
          "pl-4":
            !$view.isConstrainedWidth &&
            accessPoint === ResourceAccessPoint.LIBRARY
        })}
        placeholder={"Search tasks"}
        testId="search-tasks"
        style={InputStyle.BORDERED}
      />
    </div>
  {/if}

  <InlineSyncingFeedback
    resource={Resource.task}
    padding="cw:px-0 px-4"
    isDisableOutTransition={true}
  />

  <div
    class={cn(
      "flex flex-col gap-4 pr-1.5 overflow-auto-scrollbar grow userdata",
      {
        "px-4": accessPoint === ResourceAccessPoint.LIBRARY
      }
    )}
  >
    <TaskRecords
      bind:this={taskRecordsRef}
      data={displayedTasks}
      accessPoint={resolveAccessPoint()}
      accessPointId={resolveAccessPointId()}
      {parentBgIndex}
      subType={selectedSubType}
      isRefreshing={displayedIsRefreshing}
      {searchQuery}
      isGrowWithRows={true}
      onCreate={() => {
        requireCommandHost().runAction(PointronAction.CREATE_TASK_INLINE, {
          componentParams: {
            date:
              selectedSubType === TaskSubTypeForSwitcher.BY_DATE ||
              selectedSubType === TaskSubTypeForSwitcher.BY_MONTH
                ? selectedDate
                : undefined,
            objectiveId: objectiveId,
            collectionId: collectionId
          }
        });
      }}
    />
    <div
      bind:this={loadMoreMarker}
      use:intersection={{
        rootMargin: "100px",
        callback: () => {
          isLoadMoreVisible = true;
          if (isSearchActive) refresh({ isPagination: true });
        },
        onLeave: () => {
          isLoadMoreVisible = false;
        }
      }}
    />
    <ScrollViewBottomSpacer />
  </div>
</div>
