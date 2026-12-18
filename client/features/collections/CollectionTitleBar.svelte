<script lang="ts">
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import type { Snippet } from "svelte";
  import type { IActiveCollectionStore } from "./collection.store";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import ContextMenuAction from "@21n/ui/elements/contextMenu/ContextMenuAction.svelte";
  import { resolveCollectionContextMenu } from "./collection.store";
  import {
    type AccessMode,
    ResourceAccessPoint
  } from "@nucleum/datafn/resource.type";
  import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import Toggle from "@21n/ui/elements/toggle/Toggle.svelte";
  import AddResourceAction from "@nucleum/features/collections/AddResourceAction.svelte";
  import { CollectionType } from "@nucleum/features/collections/collection.type";
  import Avatar from "@nucleum/features/records/avatar/Avatar.svelte";
  import { objIsEmpty } from "@21n/shared-utils/obj.utils";

  import { resizeListener } from "@21n/ui/actions/resize.action";
  import { Placement } from "@21n/ui/elements/direction.enum";

  import { popover, tooltip } from "@21n/ui/actions/popover.action";

  import Tooltip from "@21n/ui/elements/text/Tooltip.svelte";

  import { PopoverTriggerMethod } from "@21n/ui/actions/popover.type";

  import { isValidAvatar } from "@nucleum/features/records/avatar/avatar.utils";
  import { resourceAction } from "@nucleum/datafn/resource.utils";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import CollectionDescriptionEditPopover from "@nucleum/features/collections/CollectionDescriptionEditPopover.svelte";
  import RecordStarStatusFeedback from "@nucleum/features/records/RecordStarStatusFeedback.svelte";
  import BackButton from "@nucleum/shell/navigation/components/BackButton.svelte";
  import ResourceInlineCloseButton from "@nucleum/shell/navigation/components/ResourceInlineCloseButton.svelte";
  import type { ICollection } from "@nucleum/features/collections/collection.type";
  import { onMount, tick, untrack } from "svelte";
  import { get } from "svelte/store";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import { ReportedSaveError } from "@nucleum/features/records/reported-save-error";
  import { resolveTitleSaveQueue } from "@nucleum/features/records/title-save-queue";
  import {
    registerCollectionTitleFinisher,
    submitCollectionTitle
  } from "@nucleum/features/collections/collection-edit-finish";
  import { withResourceActionKeys } from "@nucleum/features/records/resource-action-keys";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import StarredMark from "@nucleum/features/records/identity/StarredMark.svelte";
  import EditableTopBarTitle from "@nucleum/features/records/EditableTopBarTitle.svelte";
  import {
    isInPlaceResource,
    resolveInPlaceResourceClose
  } from "@nucleum/shared-state/resources/in-place-resource";
  import ContextActions from "@nucleum/shell/topNav/contextZone/ContextActions.svelte";
  import {
    contextZone,
    isContextZoneAccessMode,
    isResourceInContextZone
  } from "@nucleum/shell/topNav/contextZone/context-zone";
  import ContextZoneContent from "@nucleum/shell/topNav/contextZone/ContextZoneContent.svelte";
  import view from "@21n/ui/environment/view.store";

  let {
    searchQuery = $bindable(""),
    collection,
    accessMode = undefined,
    accessPoint = ResourceAccessPoint.SELF,
    isShowMetaViews = $bindable(false),
    isSingleViewMode = false,
    isConstrainedWidth = false,
    onSearch = undefined,
    onAdd = undefined,
    onCloseEditMode = undefined,
    additionalContent = undefined,
    isBodyHidden = $bindable(false)
  }: {
    searchQuery?: string;
    collection: IActiveCollectionStore;
    /** Mode this view of the collection is open in; views share one store. */
    accessMode?: AccessMode;
    accessPoint?: ResourceAccessPoint;
    isShowMetaViews?: boolean;
    isSingleViewMode?: boolean;
    isConstrainedWidth?: boolean;
    onSearch?: ((event?: CustomEvent<{ value: any }>) => void) | undefined;
    onAdd?: ((event: CustomEvent<string>) => void) | undefined;
    /** Saves and leaves edit mode; offered in the context zone. */
    onCloseEditMode?: () => void;
    additionalContent?: Snippet | undefined;
    /**
     * Set while the top bar holds the title bar's controls, so the page can
     * drop the space around the (then empty) body title bar.
     */
    isBodyHidden?: boolean;
  } = $props();
  const isContextZoneHosted = contextZone.isHosted;
  const closeInPlace = resolveInPlaceResourceClose();
  const isInPlace = isInPlaceResource();
  const isActionsInContextZone = $derived(
    isResourceInContextZone(
      $isContextZoneHosted,
      $view,
      accessMode,
      isInPlace
    )
  );


  /**
   * The top bar holds the title, search, properties and actions; the body
   * title bar stays only for embeds and while editing the collection.
   */
  const isBodyBarHidden = $derived(
    isActionsInContextZone &&
      accessPoint !== ResourceAccessPoint.MARKDOWN_EMBED &&
      !$collection.isInEditMode
  );
  $effect(() => {
    isBodyHidden = isBodyBarHidden;
  });

  /** The top bar search, expanded from its icon; hides the other actions. */
  let isTopSearchOpen = $state(false);
  let topSearchRef = $state<TextInput | undefined>(undefined);
  async function openTopSearch() {
    isTopSearchOpen = true;
    await tick();
    topSearchRef?.focus();
  }
  function closeTopSearch() {
    searchQuery = "";
    onSearch?.();
    isTopSearchOpen = false;
  }

  let isSearchFocused = $state(false);
  let searchBoxRef = $state<TextInput | undefined>(undefined);
  let rightPartWidth = $state(0);

  let isMiniSearch = $derived(rightPartWidth < 530);
  let isDetailsBesideTitleRenderable = $derived(
    !isConstrainedWidth && (!isMiniSearch || (isMiniSearch && !isSearchFocused))
  );

  /**
   * The body title's draft, kept apart from the collection store: a failed
   * save rolls the store back, which would otherwise drop what was typed.
   * It follows the stored title until the user edits it in this edit session.
   */
  let titleDraft = $state("");
  let isTitleEdited = false;
  const titleQueue = untrack(() => resolveTitleSaveQueue(collection.id.toString()));

  $effect(() => {
    const isEditing = $collection.isInEditMode;
    const stored = $collection.label ?? "";
    untrack(() => {
      if (!isEditing) isTitleEdited = false;
      if (!isTitleEdited) titleDraft = stored;
    });
  });

  /** Saves already given a failure toast, so callers sharing one save report it once. */
  const reportedSaves = new WeakSet<Promise<unknown>>();

  /**
   * Saves a title through the shared queue. Once it saves and the draft
   * still reads the same, the draft counts as unedited again, so it follows
   * a title saved later from elsewhere, such as the top bar.
   */
  function submitTitle(label: string) {
    const save = submitCollectionTitle(
      titleQueue,
      label,
      get(collection).label ?? "",
      (next) => collection.modify({ label: next })
    );
    if (!reportedSaves.has(save)) {
      reportedSaves.add(save);
      save.catch(reportTitleSaveFailure);
    }
    return save.then(() => {
      if (titleDraft.trim() === label) isTitleEdited = false;
    });
  }

  function reportTitleSaveFailure(error: unknown) {
    logger.error({ at: "CollectionTitleBar.saveTitle", error });
    if (error instanceof ReportedSaveError) return;
    toasts.error("Could not save the title");
  }

  function onTitleInput() {
    isTitleEdited = true;
  }

  /** Saves the edited title once typing pauses. */
  function onLabelChange() {
    if (!isTitleEdited || !get(collection).isInEditMode) return;
    submitTitle(titleDraft.trim()).catch(() => undefined);
  }

  onMount(() => {
    const release = registerCollectionTitleFinisher(collection.id.toString(), {
      isInEditMode: () => Boolean(get(collection).isInEditMode),
      readEditedDraft: () => (isTitleEdited ? titleDraft : undefined),
      settlePendingSaves: () =>
        titleQueue.resolveLatestSave()?.catch(() => undefined),
      submit: submitTitle
    });
    return () => {
      release();
      if (isTitleEdited && get(collection).isInEditMode) {
        submitTitle(titleDraft.trim()).catch(() => undefined);
      }
    };
  });

  function onAvatarChange() {
    collection.modify({ avatar: $collection.avatar });
  }

  function onSearchQueryChange(e: any) {
    onSearch?.(e);
  }

  function openPropertiesEditor() {
    requireCommandHost().runAction(
      resourceAction(Resource.property, ResourceActionType.EDIT),
      {
        componentParams: {
          id: collection?.id
        }
      }
    );
  }

  function resolveSearchPlaceholder(count: number) {
    return `Search this collection ${count ? `(${count} items)` : ""}`;
  }

  function resolveCollectionForContextMenu() {
    return $collection as unknown as ICollection;
  }

  const isKeyedMenu = $derived(isContextZoneAccessMode(accessMode) || isInPlace);

  /**
   * The collection's own menu, with the single-key letters shown and run while
   * it is open as a page or split, or shown in place inside another resource,
   * where those keys apply.
   */
  function resolveKeyedCollectionMenu() {
    const menu = resolveCollectionContextMenu(
      resolveCollectionForContextMenu(),
      ResourceAccessPoint.SELF,
      { accessMode }
    );
    return isKeyedMenu ? withResourceActionKeys(menu) : menu;
  }
</script>

{#snippet topBarTitle()}
  <EditableTopBarTitle
    id={collection.id}
    label={$collection.label}
    avatar={$collection.avatar}
    fallbackIcon="collection"
    placeholder="Untitled collection"
    inputLabel="Collection name"
    testId="collection-top-bar-title"
    onRename={(label) => collection.modify({ label })}
    onAvatarChange={(avatar) => collection.modify({ avatar: avatar ?? null } as never)}
  />
{/snippet}

{#snippet propertiesIndicator()}
  <button
    class="flex shrink-0 text-b3 text-fgs3 rounded-md border border-brs3 hover:bg-bgs2"
    onclick={openPropertiesEditor}
    data-testid="collection-properties-indicator"
    use:tooltip={{
      text: "Edit properties"
    }}
  >
    <span class="flex gap-2 items-center px-2 py-0.5">
      <Icon icon="ph:cube-light" size={Size.sm} class="stroke-fgs3" />
      {$collection.properties?.length ?? 0}
    </span>
    {#if $collection.typeToExtend}
      <span class="flex rounded-r-md bg-bgs2 px-2 py-0.5">
        + {$collection.typeToExtend.properties?.length ?? 0}
      </span>
    {/if}
  </button>
{/snippet}

{#snippet topBarControls()}
  {#if isTopSearchOpen}
    <span
      class="flex self-stretch items-center"
      data-testid="collection-top-bar-search"
      role="search"
    >
      <TextInput
        style={InputStyle.BORDERED}
        fieldSize={Size.sm}
        isBoxed={true}
        cellEdges="start"
        bind:value={searchQuery}
        bind:this={topSearchRef}
        icon="search"
        width="w-[min(32rem,45vw)]"
        placeholder={resolveSearchPlaceholder($collection.totalItemCount ?? 0)}
        isShowClearControl={true}
        isPreventKeyboardToolbar={true}
        onKeydown={(event) => {
          if (event.detail.key !== "Escape") return;
          event.detail.preventDefault();
          closeTopSearch();
        }}
        onBlur={() => {
          if (!searchQuery) isTopSearchOpen = false;
        }}
        onCancel={closeTopSearch}
        onInput={onSearchQueryChange}
      />
    </span>
  {:else}
    {#if $collection.description}
      <Button
        icon="info"
        size={Size.sm}
        style={ButtonStyle.GHOST}
        isBoxed={true}
        tooltip={$collection.description}
        ariaLabel="Collection description"
        testId="collection-top-bar-description"
      />
    {/if}
    <StarredMark
      isStarred={Boolean($collection.isStarred)}
      tooltip="Unstar collection"
      onUnstar={() => collection.modify({ isStarred: false })}
    />
    {#if $collection.type === CollectionType.TYPED}
      <span class="flex items-center px-2 app-framed:px-1">
        {@render propertiesIndicator()}
      </span>
    {/if}
    {#if $collection.totalItemCount}
      <Button
        icon="search"
        size={Size.sm}
        style={ButtonStyle.GHOST}
        isBoxed={true}
        tooltip={resolveSearchPlaceholder($collection.totalItemCount)}
        ariaLabel={resolveSearchPlaceholder($collection.totalItemCount)}
        testId="collection-top-bar-search-open"
        onclick={openTopSearch}
      />
    {/if}
    {@render collectionActions(false)}
  {/if}
{/snippet}

{#snippet collectionActions(isCloseShown: boolean)}
  {@render additionalContent?.()}
  {#if !$collection.isInEditMode}
    <Toggle
      icon="edit"
      tooltip="Enter edit mode"
      isBoxed={isActionsInContextZone}
      size={isActionsInContextZone ? Size.sm : Size.md}
      bgSize={isActionsInContextZone ? Size.sm : Size.md}
      parentBgIndex={isActionsInContextZone ? 2 : 1}
      on={Boolean($collection.isInEditMode)}
      onChange={(event) => ($collection.isInEditMode = event.detail)}
    />
  {/if}
  <ContextMenuAction
    testId="resource-record-context-menu"
    menuResolver={resolveKeyedCollectionMenu}
    position={Placement.BottomCenter}
    id="collectionContextMenu"
    icon={isActionsInContextZone ? "more-outline-vertical" : undefined}
    isBoxed={isActionsInContextZone}
    actionSize={isActionsInContextZone ? Size.sm : Size.md}
    size={Size.lg}
  />
  {#if isSingleViewMode}
    <span class={cn("flex items-center", isActionsInContextZone && "px-2 app-framed:px-1")}>
      <AddResourceAction {onAdd} variant="default" />
    </span>
  {/if}
  {#if isCloseShown}
    <ResourceInlineCloseButton
      {accessMode}
      id={$collection.id}
      onClose={closeInPlace}
    />
  {/if}
{/snippet}

{#if isActionsInContextZone && accessPoint !== ResourceAccessPoint.MARKDOWN_EMBED}
  <ContextZoneContent
    isInlineFallback={false}
    isNested={isInPlace}
    title={topBarTitle}
    onCloseEditMode={$collection.isInEditMode ? onCloseEditMode : undefined}
  >
    <div
      class="flex items-center h-full app-framed:gap-1"
      data-testid="collection-context-actions"
    >
      {#if $collection.isInEditMode}
        {@render collectionActions(false)}
      {:else}
        {@render topBarControls()}
      {/if}
    </div>
  </ContextZoneContent>
{/if}

{#if accessPoint !== ResourceAccessPoint.MARKDOWN_EMBED && $collection.id}
  <ContextActions
    id={$collection.id.toString()}
    resource={Resource.collection}
    resolve={resolveKeyedCollectionMenu}
    isEnabled={isKeyedMenu}
  />
{/if}
{#if !isBodyBarHidden}
<div
  class={cn(
    "min-w-0 flex-1 gap-2 items-center sticky- top--0 py--6",
    {
      "flex justify-between": isConstrainedWidth,
      grid: !isConstrainedWidth
    },
    !isConstrainedWidth && {
      "grid-cols-[auto_1fr]": !$collection.isInEditMode,
      "grid-cols-[1fr_auto]": $collection.isInEditMode
    }
  )}
>
  <!-- TODO breadcrumbs - if launched as child from a combination i.e. if parent present, back button to previous resource - if launched from a mention or links -->

  <BackButton
    isEnabled={!$collection.isInEditMode &&
      isConstrainedWidth &&
      accessPoint !== ResourceAccessPoint.MARKDOWN_EMBED &&
      !!accessMode}
    {accessMode}
    class="truncate"
  >
    {#if $collection.type === CollectionType.TYPED}
      {@const avatar =
        !$collection.avatar || objIsEmpty($collection.avatar)
          ? $collection.typeToExtend?.avatar
          : $collection.avatar}
      {@const isAvatarPresent = isValidAvatar(avatar)}
      <span
        class={cn("flex h-10 items-center justify-center", {
          "w-12": $collection.isInEditMode,
          "w-8": isAvatarPresent && !$collection.isInEditMode
        })}
      >
        {#if $collection.isInEditMode}
          <Avatar
            bind:avatar={$collection.avatar}
            isInEditMode={true}
            onChange={onAvatarChange}
            size={Size.md}
          />
        {:else if isAvatarPresent}
          <Avatar {avatar} isInEditMode={false} size={Size.md} />
        {/if}
      </span>
    {/if}
    <span
      class={cn(
        "flex items-center gap-4 font-medium cw:text-h4 cw:h-12 text-h2 whitespace-nowrap flex-1 min-w-0 border rounded-md text-left cw:mr-0 mr-6",
        {
          "border-transparent": !$collection.isInEditMode,
          "border-brs3 px-2 max-w-xl": $collection.isInEditMode
        }
      )}
    >
      <!-- {#if $collection.avatar}
      <AvatarView avatar={$collection.avatar} size={Size.lg} />
    {/if} -->
      {#if $collection.isInEditMode}
        <TextInput
          size={Size.md}
          bind:value={titleDraft}
          placeholder="Collection title"
          style={InputStyle.PLAIN}
          width="w-full"
          onInput={onTitleInput}
          onDebouncedChange={onLabelChange}
        />
      {:else}
        {@const title =
          ($collection.label ?? "").trim() || "Untitled collection"}
        <div class="truncate userdata">{title}</div>
      {/if}
      {#if ($collection.description && isDetailsBesideTitleRenderable) || $collection.isInEditMode}
        {@const popoverComponent = $collection.isInEditMode
          ? CollectionDescriptionEditPopover
          : Tooltip}
        {@const popoverProps = $collection.isInEditMode
          ? { collection }
          : { info: { body: $collection.description, size: Size.sm } }}
        <button
          class="flex justify-center items-center"
          use:popover={{
            triggerMethod: $collection.isInEditMode
              ? [PopoverTriggerMethod.CLICK]
              : [PopoverTriggerMethod.HOVER, PopoverTriggerMethod.CLICK],
            content: popoverComponent,
            isRenderAsModalForCW: isConstrainedWidth,
            componentProps: popoverProps
          }}
          use:tooltip={{
            disabled: !$collection.isInEditMode,
            text: "Collection description"
          }}
          type="button"
          aria-label="Collection description"
        >
          <Icon icon="info" size={Size.sm} />
        </button>
      {/if}
      {#if $collection.isStarred && isDetailsBesideTitleRenderable}
        <button
          class="flex items-center justify-center"
          type="button"
          aria-pressed={$collection.isStarred}
          onclick={() => {
            collection.modify({ isStarred: false });
          }}
          use:tooltip={{ text: "Unstar collection" }}
        >
          <RecordStarStatusFeedback
            isStarred={$collection.isStarred}
            size={Size.md}
          />
        </button>
      {/if}
      {#if !$collection.isInEditMode && $collection.type === CollectionType.TYPED && isDetailsBesideTitleRenderable}
        <button
          class="flex text-b3 text-fgs3 rounded-md border border-brs3"
          onclick={openPropertiesEditor}
          use:tooltip={{
            text: "Edit properties"
          }}
        >
          <span class="flex gap-2 items-center px-2 py-0.5">
            <Icon icon="ph:cube-light" size={Size.sm} class="stroke-fgs3" />
            {$collection.properties?.length ?? 0}
          </span>
          {#if $collection.typeToExtend}
            <span class="flex rounded-r-md bg-bgs2 px-2 py-0.5">
              + {$collection.typeToExtend.properties?.length ?? 0}
            </span>
          {/if}
        </button>
      {:else if $collection.isInEditMode && $collection.type === CollectionType.TYPED && !isConstrainedWidth}
        <button
          class="flex text-b3 text-fgs3 rounded-md border border-brs3 px-2 py-0.5 items-center gap-1 hover:bg-bgs2"
          onclick={openPropertiesEditor}
        >
          <Icon icon="ph:cube-light" size={Size.sm} class="stroke-fgs3" />
          Edit properties ({$collection.properties?.length ?? 0})
        </button>
      {/if}
    </span>
  </BackButton>

  {#if isConstrainedWidth && accessPoint !== ResourceAccessPoint.MARKDOWN_EMBED && !isActionsInContextZone}
    <div class="flex gap-2 justify-center items-center">
      <ContextMenuAction
        testId="resource-record-context-menu"
        menuResolver={resolveKeyedCollectionMenu}
        position={Placement.Left}
        id="collectionContextMenu"
        size={Size.lg}
      />
      <ResourceInlineCloseButton
        {accessMode}
        id={$collection.id}
        onClose={closeInPlace}
      />
    </div>
  {:else if accessPoint !== ResourceAccessPoint.MARKDOWN_EMBED}
    <span
      class="flex gap-3 justify-end items-center"
      use:resizeListener={(e) => {
        if (isSearchFocused) return;
        rightPartWidth = e.width;
      }}
    >
      {#if !$collection.isInEditMode && $collection.totalItemCount}
        <div
          class={cn(
            "flex rounded-full h-full transition-all duration-250 ease-in-out",
            {
              "border-aps1": isSearchFocused,
              "border-brs3 max-w-2xl": !isSearchFocused,
              "min-w-0 flex-1 border px-3 py-1.5":
                !isMiniSearch || isSearchFocused
            }
          )}
        >
          {#if isMiniSearch && !isSearchFocused}
            <button
              type="button"
              onclick={async () => {
                isSearchFocused = true;
                await tick();
                searchBoxRef?.focus();
              }}
              class="flex items-center justify-center"
              title={resolveSearchPlaceholder($collection.totalItemCount)}
            >
              <Icon icon="search" />
            </button>
          {:else}
            <TextInput
              style={InputStyle.PLAIN}
              bind:value={searchQuery}
              bind:this={searchBoxRef}
              icon="search"
              placeholder={resolveSearchPlaceholder($collection.totalItemCount)}
              onFocus={() => (isSearchFocused = true)}
              onBlur={() => (isSearchFocused = false)}
              isShowClearControl={searchQuery !== "" || isSearchFocused}
              onCancel={() => {
                searchQuery = "";
                onSearch?.();
                isSearchFocused = false;
              }}
              onInput={onSearchQueryChange}
            />
          {/if}
        </div>
      {/if}
      {#if !isSearchFocused && !isActionsInContextZone}
        {@render collectionActions(true)}
      {/if}
    </span>
  {/if}
</div>
{/if}
