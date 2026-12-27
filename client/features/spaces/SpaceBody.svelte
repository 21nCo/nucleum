<script lang="ts">
  import ResourcePageSkeleton from "@21n/ui/elements/feedback/animations/ResourcePageSkeleton.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import EditModeCloseButton from "@21n/ui/elements/button/EditModeCloseButton.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import { onMount } from "svelte";
  import { toSvelteStore } from "@datafn/svelte";
  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import type { AccessMode } from "@nucleum/datafn/resource.type";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import { appMenuStore } from "@nucleum/shell/navigation/app-menu.store";
  import { SpaceView } from "@nucleum/features/spaces/space.type";
  import { ActiveSpaceStore } from "@nucleum/features/spaces/space.store";
  import SpaceHeader from "@nucleum/features/spaces/SpaceHeader.svelte";
  import SpaceSideNav from "@nucleum/features/spaces/SpaceSideNav.svelte";
  import SpaceWall from "@nucleum/features/spaces/SpaceWall.svelte";
  import SpaceContextZone, {
    SPACE_VIEW_OPTIONS
  } from "@nucleum/features/spaces/SpaceContextZone.svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import ContextActions from "@nucleum/shell/topNav/contextZone/ContextActions.svelte";
  import { resolveKeyedSpacePageMenu } from "@nucleum/features/spaces/space-page-menu";
  import { keyedContextActions } from "@nucleum/features/records/resource-action-keys";
  import type SpaceSideNavComponent from "@nucleum/features/spaces/SpaceSideNav.svelte";
  import SpaceTopBarTitle from "@nucleum/features/spaces/SpaceTopBarTitle.svelte";
  import ContextZoneContent from "@nucleum/shell/topNav/contextZone/ContextZoneContent.svelte";
  import {
    contextZone,
    getContextZonePane,
    type ContextZoneViews
  } from "@nucleum/shell/topNav/contextZone/context-zone";

  let {
    spaceId,
    parentId = undefined,
    ancestors,
    accessMode = undefined,
    isEmbedded = false,
    onBack,
    onFocusSpace,
    onFocusDepth = undefined
  }: {
    spaceId: string;
    /** Space one level up in the focus path, when this space is focused inside another. */
    parentId?: string;
    /** Spaces open above this one, from the root down. */
    ancestors: string[];
    accessMode?: AccessMode;
    isEmbedded?: boolean;
    onBack: () => void;
    onFocusSpace: (spaceId: string) => void;
    /** Focuses the space at this depth of the open path; 0 is the root. */
    onFocusDepth?: (depth: number) => void;
  } = $props();

  const store = ActiveSpaceStore.resolve(spaceId);
  const isContextZoneHosted = contextZone.isHosted;
  let sideNav = $state<SpaceSideNavComponent | undefined>();
  const viewStore = $derived(
    ancestors.length ? ActiveSpaceStore.resolve(ancestors[0]) : store
  );
  const parentStore = $derived.by(() =>
    parentId
      ? toSvelteStore<{ id: string; label?: string }[]>(
          datafn.space.signal({
            filters: { id: parentId },
            select: ["id", "label"],
            metadata: { includeTrashed: true, includeArchived: true }
          }),
          { initialData: [] }
        )
      : undefined
  );
  /** Spaces above this one, root first, named for the top bar's path row. */
  const ancestorStore = $derived.by(() =>
    toSvelteStore<{ id: string; label?: string }[]>(
      datafn.space.signal({
        filters: { id: { $in: ancestors } },
        select: ["id", "label"],
        metadata: { includeTrashed: true, includeArchived: true }
      }),
      { initialData: [] }
    )
  );
  const ancestorPath = $derived(
    ancestors.map((id) => ({
      id,
      label:
        ($ancestorStore?.data ?? []).find((space) => space.id === id)?.label ||
        "Untitled space"
    }))
  );
  /** Spaces focused below the root, down to this one, for the top bar path. */
  const focusedIds = $derived(
    ancestors.length ? [...ancestors.slice(1), spaceId] : []
  );
  const focusedStore = $derived.by(() =>
    toSvelteStore<{ id: string; label?: string }[]>(
      datafn.space.signal({
        filters: { id: { $in: focusedIds } },
        select: ["id", "label"],
        metadata: { includeTrashed: true, includeArchived: true }
      }),
      { initialData: [] }
    )
  );
  const focusedPath = $derived(
    focusedIds.map((id) => ({
      id,
      label:
        ($focusedStore?.data ?? []).find((space) => space.id === id)?.label ||
        "Untitled space"
    }))
  );
  let isLoaded = $state(false);
  const view = $derived($viewStore?.view ?? SpaceView.SIDENAV);
  const isPinned = $derived(appMenuStore.isSpacePinned(spaceId, $appMenuStore));
  const parentLabel = $derived(
    parentStore ? ($parentStore?.data?.[0]?.label ?? "") : undefined
  );
  const backActionText = $derived(
    parentId ? `Back to ${parentLabel || "Untitled space"}` : undefined
  );

  onMount(() => {
    Promise.all([
      store.init(accessMode),
      viewStore === store
        ? undefined
        : viewStore.init(undefined, { isRecordedInRecents: false })
    ]).then(() => (isLoaded = true));
    return () => {
      if ($store?.isInEditMode) store.setEditMode(false);
      if ($store?.isTitleEditing) store.setTitleEditing(false);
      if (viewStore !== store && $viewStore?.isTitleEditing) {
        viewStore.setTitleEditing(false);
      }
    };
  });

  function togglePin() {
    if (isPinned) appMenuStore.unpinSpace(spaceId);
    else appMenuStore.pinSpace(spaceId);
  }

  /**
   * The focused space's menu for the super bar and its single-key letters:
   * a sub space's actions act on it, not the root. It holds Maximize, as the
   * top bar's space menu does while its letters apply. An item opened inside
   * the space registers its own menu later in the same pane, so it takes
   * precedence until it closes.
   */
  function resolveSpaceMenu() {
    if (!$store) return [];
    return resolveKeyedSpacePageMenu($store, {
      isKeyed: true,
      isPinned,
      onRename: () => store.setTitleEditing(true),
      onTogglePin: togglePin,
      onChanged: () => store.init(undefined, { isRecordedInRecents: false }),
      isMaximizeShown: true
    });
  }

  /**
   * Whether this space and the root whose view it shows loaded their records,
   * so their actions can run. A failed reload keeps the earlier snapshot.
   */
  const hasLoadedRecords = $derived(
    [$store, $viewStore].every(
      (space) => !!space?.id && !space.isMissing && !space.isLoadFailed
    )
  );

  /**
   * Page letters run the newest actions registered for the pane the user
   * works in, such as an item opened inside the space, so the space menu
   * shows them only while they act on this space in this page or split, and
   * not while the user works in another pane, such as Calendar beside it.
   */
  const letterTarget = keyedContextActions;
  const pane = getContextZonePane();
  const isLetterTarget = $derived(
    $letterTarget?.id === spaceId && $letterTarget.pane.id === pane.id
  );

  /**
   * Switches the space layout. Edit mode belongs to the layout it was opened
   * in, so switching to another layout leaves it.
   */
  function changeView(next: SpaceView) {
    if (next !== view && $store?.isInEditMode) store.setEditMode(false);
    viewStore.updateView(next);
  }

  // The keys move the space layout only when no page switcher on this pane,
  // such as the tabs of a resource shown inside the space, registers views.
  const layoutViews = $derived<ContextZoneViews>({
    values: SPACE_VIEW_OPTIONS.map((option) => option.value),
    active: view,
    select: (value) => {
      if (value !== view) changeView(value as SpaceView);
    }
  });
</script>

{#if isLoaded && hasLoadedRecords}
  <ContextActions
    id={spaceId}
    resource={Resource.space}
    resolve={resolveSpaceMenu}
  />
{/if}

{#if isLoaded && !$store?.isMissing}
  <ContextZoneContent
    isInlineFallback={false}
    fallbackViews={layoutViews}
    title={spaceTitle}
    hostTitle={spaceHostTitle}
    aboveTitle={ancestors.length > 0 ? ancestorTrail : undefined}
    onNestedBack={() => sideNav?.goBack()}
    onCloseEditMode={$store?.isInEditMode
      ? () => store.setEditMode(false)
      : undefined}
  >
    <SpaceContextZone
      {store}
      {view}
      {isPinned}
      onTogglePin={togglePin}
      onViewChange={changeView}
      isKeyed={isLetterTarget}
    />
  </ContextZoneContent>
{/if}

{#snippet focusedPathTrail(isCompact: boolean, onPick: (depth: number) => void)}
  {#each focusedPath as level, index (level.id)}
    <span class="shrink-0 px-0.5 text-fgs3" aria-hidden="true">/</span>
    {#if index === focusedPath.length - 1 && !isCompact}
      <span class="min-w-0 truncate px-1" data-testid="space-top-bar-focused"
        >{level.label}</span
      >
    {:else}
      <UnstyledButton
        type="button"
        class={cn(
          "min-w-0 max-w-[10rem] truncate px-1 rounded hover:bg-bgs3 hover:text-fgs1",
          isCompact
            ? "h-4 leading-4 text-b3 text-fgs2"
            : "h-8 font-normal text-fgs2"
        )}
        data-testid="space-top-bar-ancestor"
        onclick={() => onPick(index + 1)}>{level.label}</UnstyledButton
      >
    {/if}
  {/each}
{/snippet}

{#snippet spaceTitle()}
  <SpaceTopBarTitle {store} />
{/snippet}

{#snippet ancestorTrail()}
  <span
    class="flex items-center min-w-0 gap-0.5"
    data-testid="space-top-bar-ancestors"
  >
    {#each ancestorPath as level, index (level.id)}
      {#if index > 0}
        <span class="shrink-0 text-fgs3" aria-hidden="true">/</span>
      {/if}
      <UnstyledButton
        type="button"
        class="min-w-0 max-w-[10rem] truncate h-4 leading-4 px-1 rounded text-b3 text-fgs2 hover:bg-bgs3 hover:text-fgs1"
        data-testid="space-top-bar-ancestor"
        onclick={() => onFocusDepth?.(index)}>{level.label}</UnstyledButton
      >
    {/each}
  </span>
{/snippet}

{#snippet spaceHostTitle()}
  <SpaceTopBarTitle
    store={viewStore}
    isCompact={true}
    onSelect={() => {
      sideNav?.deselect();
      if (focusedPath.length > 0) onFocusDepth?.(0);
    }}
  />
  {#if focusedPath.length > 0}
    {@render focusedPathTrail(true, (depth) => {
      if (depth === focusedPath.length) sideNav?.deselect();
      else onFocusDepth?.(depth);
    })}
  {/if}
{/snippet}

{#snippet header()}
  <SpaceHeader
    {store}
    titleStore={viewStore}
    {parentLabel}
    onBack={parentId ? onBack : undefined}
    {view}
    {isPinned}
    isCompact={$isContextZoneHosted}
    onTogglePin={togglePin}
    onViewChange={changeView}
  />
{/snippet}

{#if !isLoaded}
  <ResourcePageSkeleton shape="sidenav" testId="space-loading" />
{:else if $store?.isLoadFailed}
  <EmptyStatusView
    mainText="Could not load this space"
    subText="Reopen it to try again"
    isSearchContext={false}
    actionText={backActionText}
    onclick={parentId ? onBack : undefined}
  />
{:else if $store?.isMissing}
  <EmptyStatusView
    mainText="Space not found"
    subText="It may have been deleted or not synced to this device yet"
    isSearchContext={false}
    actionText={backActionText}
    onclick={parentId ? onBack : undefined}
  />
{:else if view === SpaceView.WALL}
  <SpaceWall {spaceId} focusChain={ancestors} {header} {onFocusSpace} />
{:else}
  {#key `${spaceId}/${isEmbedded}`}
    <SpaceSideNav
      bind:this={sideNav}
      {spaceId}
      focusChain={ancestors}
      {isEmbedded}
      {header}
      {onFocusSpace}
    />
  {/key}
{/if}

{#if isLoaded && $store?.isInEditMode}
  <EditModeCloseButton
    placement="bottom"
    onClose={() => store.setEditMode(false)}
  />
{/if}
