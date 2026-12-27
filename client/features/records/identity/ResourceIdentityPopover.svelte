<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";
  import type { Resource } from "@nucleum/datafn/resource.enum";
  import IdentityAvatar from "@nucleum/features/records/identity/IdentityAvatar.svelte";
  import {
    resolveAddChoices,
    resolveIdentityLabel,
    type IdentityCollection
  } from "@nucleum/features/records/identity/resource-identity";
  import {
    CollectionNameUndecidedError,
    queryAddableCollections,
    queryCollectionsNamed
  } from "@nucleum/features/records/identity/identity-collections";

  let {
    getCollections,
    typeIcon,
    typeLabel,
    collectionResource,
    onBrowseType,
    onOpenCollection,
    onLink,
    onUnlink,
    onCreateCollection,
    isReadOnly = false,
    closeCallback = () => {}
  }: {
    /** Read live: a popover mounts its props once. */
    getCollections: () => IdentityCollection[];
    typeIcon: string;
    typeLabel: string;
    /** The kind of collection this resource can join. */
    collectionResource: Resource;
    onBrowseType: () => void;
    onOpenCollection: (event: MouseEvent, id: IRecordId) => void;
    onLink: (id: IRecordId) => Promise<unknown>;
    onUnlink: (id: IRecordId) => Promise<unknown>;
    /** Creates a collection of `resource` named `label`. */
    onCreateCollection: (
      label: string,
      resource: Resource
    ) => Promise<{ id: IRecordId }>;
    isReadOnly?: boolean;
    closeCallback?: () => void;
  } = $props();

  const collections = $derived(getCollections());

  let isAdding = $state(false);
  let query = $state("");
  /** The most recently changed collections, loaded when adding starts. */
  let recent = $state<IdentityCollection[]>([]);
  /** Collections found by the search for `searchedQuery`. */
  let searched = $state<IdentityCollection[]>([]);
  let isLoading = $state(false);
  let isBusy = $state(false);
  let activeIndex = $state(0);
  let input = $state<TextInput | undefined>();
  let addButton = $state<HTMLButtonElement | undefined>();
  /** Id of the choices list; each choice's id adds its index. */
  const listId = `resource-identity-list-${generateSimpleRandomId()}`;

  /** The typed name the last successful search looked up. */
  let searchedQuery = $state("");
  /** The typed name whose search failed, until it is retried. */
  let failedQuery = $state<string | undefined>(undefined);
  /**
   * The typed name too many collection names contain to tell whether it is
   * taken; Create waits for a longer name.
   */
  let undecidedQuery = $state<string | undefined>(undefined);
  let searchToken = 0;
  /** Recent and searched collections; a searched row is the newer one. */
  const candidates = $derived.by(() => {
    const found = new Set(searched.map((c) => c.id.toString()));
    return [...searched, ...recent.filter((c) => !found.has(c.id.toString()))];
  });
  /**
   * Whether the matches are complete for what is typed: the recent
   * collections loaded and, with a name typed, the search for it succeeded.
   * Create is offered only then, so an existing collection is not made twice.
   */
  const isSettled = $derived(
    !isLoading && (!query.trim() || searchedQuery === query.trim())
  );
  const isNameUndecided = $derived(
    !!query.trim() && undecidedQuery === query.trim()
  );
  const isSearchFailed = $derived(
    !!query.trim() && failedQuery === query.trim()
  );
  const resolvedChoices = $derived(
    resolveAddChoices(candidates, collections, query)
  );
  const choices = $derived(
    isSettled
      ? resolvedChoices
      : { matches: resolvedChoices.matches, createLabel: undefined }
  );

  /** A typed name also searches all collections, not only recent ones. */
  $effect(() => {
    const needle = query.trim();
    if (!isAdding || !needle) return;
    untrack(() => search(needle));
  });

  /**
   * Looks up collections whose name contains `needle`, and those named it
   * exactly, which wider matches cannot crowd out. Only the latest lookup
   * counts, and Create waits for it.
   */
  function search(needle: string) {
    const token = ++searchToken;
    searchedQuery = "";
    undecidedQuery = undefined;
    Promise.all([
      queryCollectionsNamed(collectionResource, needle).then(
        (named) => ({ named, isUndecided: false }),
        (error) => {
          if (error instanceof CollectionNameUndecidedError) {
            return { named: [], isUndecided: true };
          }
          throw error;
        }
      ),
      queryAddableCollections(collectionResource, { search: needle })
    ])
      .then(([{ named, isUndecided }, containing]) => {
        if (token !== searchToken) return;
        const ids = new Set(named.map((c) => c.id.toString()));
        searched = [
          ...named,
          ...containing.filter((c) => !ids.has(c.id.toString()))
        ];
        failedQuery = undefined;
        if (isUndecided) undecidedQuery = needle;
        else searchedQuery = needle;
      })
      .catch((error) => {
        if (token !== searchToken) return;
        logger.error({ at: "ResourceIdentityPopover.search", error });
        failedQuery = needle;
      });
  }

  /** Runs the failed lookup again, keeping focus in the search field. */
  function retrySearch() {
    input?.focus();
    failedQuery = undefined;
    search(query.trim());
  }
  const rowCount = $derived(
    choices.matches.length + (choices.createLabel ? 1 : 0)
  );

  $effect(() => {
    if (activeIndex >= rowCount) activeIndex = Math.max(0, rowCount - 1);
  });

  async function startAdding() {
    isAdding = true;
    query = "";
    activeIndex = 0;
    await tick();
    input?.focus();
    isLoading = true;
    try {
      recent = await queryAddableCollections(collectionResource);
    } catch (error) {
      logger.error({ at: "ResourceIdentityPopover.startAdding", error });
      toasts.error();
    } finally {
      isLoading = false;
    }
  }

  /** Leaves the search, returning focus to "Add to collection…". */
  function stopAdding() {
    isAdding = false;
    query = "";
    searched = [];
    searchedQuery = "";
    failedQuery = undefined;
    undecidedQuery = undefined;
    tick().then(() => addButton?.focus());
  }

  async function add(id: IRecordId) {
    if (isBusy) return;
    isBusy = true;
    try {
      await onLink(id);
      stopAdding();
    } catch (error) {
      logger.error({ at: "ResourceIdentityPopover.add", error });
      toasts.error();
    } finally {
      isBusy = false;
    }
  }

  async function create(label: string) {
    if (isBusy) return;
    isBusy = true;
    try {
      const collection = await onCreateCollection(label, collectionResource);
      await onLink(collection.id);
      stopAdding();
    } catch (error) {
      logger.error({ at: "ResourceIdentityPopover.create", error });
      toasts.error();
    } finally {
      isBusy = false;
    }
  }

  function choose(index: number) {
    const match = choices.matches[index];
    if (match) void add(match.id);
    else if (choices.createLabel) void create(choices.createLabel);
  }

  function onKeydown({ detail: event }: CustomEvent<KeyboardEvent>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      activeIndex = (activeIndex + 1) % Math.max(rowCount, 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      activeIndex =
        (activeIndex - 1 + Math.max(rowCount, 1)) % Math.max(rowCount, 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (rowCount > 0) choose(activeIndex);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      stopAdding();
    }
  }

  async function unlink(id: IRecordId) {
    try {
      await onUnlink(id);
    } catch (error) {
      logger.error({ at: "ResourceIdentityPopover.unlink", error });
      toasts.error();
    }
  }

  /** Names the popup as its trigger does, such as the collections the item is in. */
  const label = $derived(resolveIdentityLabel(collections, typeLabel));
  /** The popup itself, which takes focus as it opens so the keyboard starts inside it. */
  let dialogEl = $state<HTMLElement | undefined>();
  onMount(() => dialogEl?.focus({ preventScroll: true }));
</script>

<div
  bind:this={dialogEl}
  role="dialog"
  aria-label={label}
  tabindex="-1"
  class="flex flex-col gap-0.5 w-72 p-1.5 rounded-xl border border-brs2 bg-bgs1 shadow-lg outline-none"
  data-testid="resource-identity-popover"
>
  {#if isAdding}
    <div class="flex items-center gap-2 px-2 h-9 rounded-lg bg-bgs2">
      <Icon icon="search" size={Size.sm} class="shrink-0 text-fgs3" />
      <div class="flex-1 min-w-0 text-fgs1 [&_input]:placeholder:text-fgs3">
        <TextInput
          bind:this={input}
          bind:value={query}
          style={InputStyle.PLAIN}
          placeholder="Find or create a collection"
          ariaLabel="Find or create a collection"
          combobox={{
            listId,
            activeId: rowCount > 0 ? `${listId}-${activeIndex}` : undefined
          }}
          isPreventKeyboardToolbar={true}
          testId="resource-identity-search"
          {onKeydown}
          onInput={() => (activeIndex = 0)}
        />
      </div>
    </div>
    <div
      class="flex flex-col gap-0.5 max-h-64 overflow-y-auto pt-1"
      role="listbox"
      id={listId}
      aria-label="Collections"
    >
      {#each choices.matches as collection, index (collection.id.toString())}
        <UnstyledButton
          type="button"
          role="option"
          id={`${listId}-${index}`}
          aria-selected={index === activeIndex}
          class={cn(
            "flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left text-b1 text-fgs1",
            index === activeIndex ? "bg-bgs3" : "hover:bg-bgs2"
          )}
          data-testid="resource-identity-choice"
          onmouseenter={() => (activeIndex = index)}
          onclick={() => add(collection.id)}
        >
          <IdentityAvatar {collection} />
          <span class="truncate">{collection.label || "Untitled"}</span>
        </UnstyledButton>
      {/each}
      {#if choices.createLabel}
        {@const index = choices.matches.length}
        <UnstyledButton
          type="button"
          role="option"
          id={`${listId}-${index}`}
          aria-selected={index === activeIndex}
          class={cn(
            "flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left text-b1 text-fgs1",
            index === activeIndex ? "bg-bgs3" : "hover:bg-bgs2"
          )}
          data-testid="resource-identity-create"
          onmouseenter={() => (activeIndex = index)}
          onclick={() => create(choices.createLabel!)}
        >
          <span
            class="inline-flex shrink-0 items-center justify-center w-[22px] h-[22px] rounded-md bg-bgs3"
            ><Icon icon="plus" size={Size.xs} /></span
          >
          <span class="truncate">Create “{choices.createLabel}”</span>
        </UnstyledButton>
      {/if}
      {#if isSearchFailed}
        <div
          class="flex items-center justify-between gap-2 px-2 py-2 text-b2 text-fgs3"
          data-testid="resource-identity-search-failed"
        >
          <span>Could not look up collections</span>
          <UnstyledButton
            type="button"
            class="px-2 py-0.5 rounded-md text-fgs1 hover:bg-bgs2"
            onclick={retrySearch}>Retry</UnstyledButton
          >
        </div>
      {:else if isNameUndecided}
        <div
          class="px-2 py-2 text-b2 text-fgs3"
          data-testid="resource-identity-name-undecided"
        >
          Many collections contain this name. Type more of it to create one.
        </div>
      {:else if rowCount === 0}
        <div class="px-2 py-2 text-b2 text-fgs3">
          {isSettled ? "Type a name to create a collection" : "Loading…"}
        </div>
      {/if}
    </div>
  {:else}
    <div class="px-2 pt-1 pb-1 text-b3 font-semibold text-fgs3">
      {collections.length === 0
        ? "Not in any collection"
        : `In ${collections.length} ${collections.length === 1 ? "collection" : "collections"}`}
    </div>
    {#each collections as collection (collection.id.toString())}
      <div class="group flex items-center gap-1 rounded-lg hover:bg-bgs2">
        <UnstyledButton
          type="button"
          class="flex flex-1 min-w-0 items-center gap-2.5 px-2 py-1.5 text-left text-b1 text-fgs1"
          data-testid="resource-identity-collection"
          onclick={(event) => {
            const open = onOpenCollection;
            const close = closeCallback;
            open(event, collection.id);
            close();
          }}
        >
          <IdentityAvatar {collection} />
          <span class="truncate">{collection.label || "Untitled"}</span>
        </UnstyledButton>
        {#if !isReadOnly}
          <UnstyledButton
            type="button"
            class="flex items-center justify-center w-7 h-7 mr-1 rounded-md text-fgs3 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-bgs3 hover:text-fgs1"
            aria-label={`Remove from ${collection.label || "Untitled"}`}
            data-testid="resource-identity-remove"
            onclick={(event) => {
              event.stopPropagation();
              void unlink(collection.id);
            }}
          >
            <Icon icon="close" size={Size.sm} />
          </UnstyledButton>
        {/if}
      </div>
    {/each}
    {#if !isReadOnly}
      <UnstyledButton
        bind:ref={addButton}
        type="button"
        class="flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left text-b1 text-fgs2 hover:bg-bgs2 hover:text-fgs1"
        data-testid="resource-identity-add"
        onclick={(event) => {
          event.stopPropagation();
          void startAdding();
        }}
      >
        <span
          class="inline-flex shrink-0 items-center justify-center w-[22px] h-[22px] rounded-md bg-bgs3"
          ><Icon icon="plus" size={Size.xs} /></span
        >
        Add to collection…
      </UnstyledButton>
    {/if}
    <div class="h-px my-1 mx-1 bg-brs2"></div>
    <UnstyledButton
      type="button"
      class="flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left text-b1 text-fgs1 hover:bg-bgs2"
      data-testid="resource-identity-type"
      onclick={() => {
        const browse = onBrowseType;
        const close = closeCallback;
        browse();
        close();
      }}
    >
      <span class="inline-flex shrink-0 items-center justify-center w-[22px] h-[22px]"
        ><Icon icon={typeIcon} size={Size.sm} /></span
      >
      <span class="flex-1 truncate">{typeLabel}</span>
      <span class="text-b3 text-fgs3">All in Library</span>
    </UnstyledButton>
  {/if}
</div>
