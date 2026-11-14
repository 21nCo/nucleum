<script lang="ts">
  import { toSvelteDataStore } from "@datafn/svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { popover, tooltip } from "@21n/ui/actions/popover.action";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";
  import LinkSearch from "@nucleum/features/memory/common/linkbox/LinkSearch.svelte";
  import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
  import { resourceInList } from "@nucleum/datafn/resource.utils";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import IdentityAvatar from "@nucleum/features/records/identity/IdentityAvatar.svelte";
  import ResourceIdentityPopover from "@nucleum/features/records/identity/ResourceIdentityPopover.svelte";
  import {
    resolveIdentityLabel,
    resolveIdentityStack,
    type IdentityCollection
  } from "@nucleum/features/records/identity/resource-identity";

  let {
    collectionIds = [],
    typeIcon,
    typeLabel,
    onBrowseType,
    onOpenCollection,
    onLink,
    onUnlink,
    isReadOnly = false,
    size = undefined
  }: {
    /** Collections the open resource belongs to. */
    collectionIds?: IRecordId[];
    typeIcon: string;
    /** The resource type, such as "Web page" or "Objective". */
    typeLabel: string;
    /** Opens Library filtered to this resource type. */
    onBrowseType: () => void;
    onOpenCollection: (event: MouseEvent, id: IRecordId) => void;
    onLink: (id: IRecordId) => Promise<unknown>;
    onUnlink: (id: IRecordId) => Promise<unknown>;
    isReadOnly?: boolean;
    /** "lg": larger tiles, for the slot above a body title. */
    size?: "lg";
  } = $props();

  const isLarge = $derived(size === "lg");
  const tile = $derived(isLarge ? 30 : 22);
  const ring = $derived(isLarge ? "ring-bgs1" : "ring-bgs2");

  const ids = $derived(
    Array.from(new Set(collectionIds.map((id) => id.toString())))
  );
  const recordsStore = $derived.by(() =>
    toSvelteDataStore(
      datafn.recordsByIdsSignal({
        ids,
        selectByResource: {
          [Resource.collection]: ["id", "label", "avatar"]
        }
      }),
      { initialData: {} }
    )
  );
  const collections = $derived<IdentityCollection[]>(
    ids
      .map((id) => ($recordsStore as Record<string, any>)?.[id])
      .filter(Boolean)
      .map((record) => ({
        id: record.id,
        label: record.label ?? "",
        avatar: record.avatar
      }))
  );
  const stack = $derived(resolveIdentityStack(collections));
  const label = $derived(resolveIdentityLabel(collections, typeLabel));

  let ref = $state<HTMLButtonElement | undefined>();
  let addAnchor = $state<HTMLSpanElement | undefined>();
  function close() {
    ref?.dispatchEvent(new CustomEvent("hide"));
  }

  /** Swaps the identity popover for the collection search, on the same spot. */
  function openAdd() {
    close();
    setTimeout(() => addAnchor?.dispatchEvent(new CustomEvent("show")), 0);
  }

  function closeAdd() {
    addAnchor?.dispatchEvent(new CustomEvent("hide"));
  }

  async function link(item: { id?: IRecordId }) {
    const id = item?.id;
    closeAdd();
    if (!id) return;
    if (collections.some((collection) => resourceInList(id)(collection.id))) {
      toasts.error("Already in this collection.");
      return;
    }
    try {
      await onLink(id);
    } catch (error) {
      logger.error({ at: "ResourceIdentity.link", error });
      toasts.error();
    }
  }
</script>

<span class="relative inline-flex shrink-0">
  <button
    bind:this={ref}
    type="button"
    class={cn(
      "relative inline-flex shrink-0 items-center pl-1 pr-1.5 mr-0.5 rounded-md text-fgs1 hover:bg-bgs3 aria-expanded:bg-bgs3",
      isLarge ? "h-10" : "h-8"
    )}
    class:pr-3={collections.length > 0}
    aria-label={label}
    data-testid="resource-identity"
    data-collection-count={collections.length}
    use:tooltip={{ text: label, isPlainText: true, direction: Placement.Right }}
    use:popover={{
      content: ResourceIdentityPopover,
      placement: Placement.BottomLeft,
      id: "resource-identity-popover",
      isRenderAsModalForCW: true,
      cwModalPosition: Placement.Top,
      componentProps: {
        getCollections: () => collections,
        typeIcon,
        typeLabel,
        onBrowseType,
        onOpenCollection,
        onUnlink,
        isReadOnly,
        onAddRequest: openAdd,
        closeCallback: close
      }
    }}
  >
    {#if collections.length === 0}
      <Icon
        icon={typeIcon}
        size={isLarge ? Size.lg : Size.sm}
        class="shrink-0"
      />
    {:else}
      {#each stack.shown as collection, index (collection.id.toString())}
        <IdentityAvatar
          {collection}
          size={tile}
          class={cn("ring-2", ring, { "-ml-1.5": index > 0 })}
        />
      {/each}
      {#if stack.overflow > 0}
        <span
          class={cn(
            "-ml-1.5 inline-flex items-center justify-center rounded-md bg-bgs4 px-1 text-[11px] font-bold text-fgs1 ring-2",
            ring
          )}
          style:height={`${tile}px`}
          style:min-width={`${tile}px`}
          aria-hidden="true">+{stack.overflow}</span
        >
      {/if}
      <span
        class="absolute right-0 bottom-0.5 flex h-3.5 w-3.5 items-center justify-center rounded bg-bgs1 ring-1 ring-brs2"
        aria-hidden="true"
      >
        <Icon icon={typeIcon} size={Size.xxs} />
      </span>
    {/if}
  </button>
  {#if !isReadOnly}
    <span
      bind:this={addAnchor}
      class="absolute left-0 bottom-0 w-px h-px pointer-events-none"
      aria-hidden="true"
      use:popover={{
        content: LinkSearch,
        placement: Placement.BottomLeft,
        id: "resource-identity-add-popover",
        isRenderAsModalForCW: true,
        cwModalPosition: Placement.Top,
        componentProps: {
          onSelectCallback: link,
          onHideCallback: closeAdd,
          searchQuery: "",
          accessPoint: ResourceAccessPoint.NODE,
          isCollectionsLane: true
        }
      }}
    ></span>
  {/if}
</span>
