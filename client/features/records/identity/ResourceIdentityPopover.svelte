<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";
  import IdentityAvatar from "@nucleum/features/records/identity/IdentityAvatar.svelte";
  import type { IdentityCollection } from "@nucleum/features/records/identity/resource-identity";

  let {
    getCollections,
    typeIcon,
    typeLabel,
    onBrowseType,
    onOpenCollection,
    onUnlink,
    isReadOnly = false,
    onAddRequest,
    closeCallback = () => {}
  }: {
    /** Read live: a popover mounts its props once. */
    getCollections: () => IdentityCollection[];
    typeIcon: string;
    typeLabel: string;
    onBrowseType: () => void;
    onOpenCollection: (event: MouseEvent, id: IRecordId) => void;
    onUnlink: (id: IRecordId) => Promise<unknown>;
    isReadOnly?: boolean;
    /** Opens the collection search to add the resource to a collection. */
    onAddRequest: () => void;
    closeCallback?: () => void;
  } = $props();

  const collections = $derived(getCollections());
  async function unlink(id: IRecordId) {
    try {
      await onUnlink(id);
    } catch (error) {
      logger.error({ at: "ResourceIdentityPopover.unlink", error });
      toasts.error();
    }
  }
</script>

<div
  class="flex flex-col gap-0.5 w-80 p-2 rounded-xl border border-brs2 bg-bgs1 shadow-lg"
  data-testid="resource-identity-popover"
>
  <div class="px-2.5 pt-1.5 pb-1 text-b3 font-semibold text-fgs3">
    {collections.length === 0
      ? "Not in any collection"
      : `In ${collections.length} ${collections.length === 1 ? "collection" : "collections"}`}
  </div>
  {#each collections as collection (collection.id.toString())}
    <div class="group flex items-center gap-1 rounded-lg hover:bg-bgs2">
      <button
        type="button"
        class="flex flex-1 min-w-0 items-center gap-2.5 px-2.5 py-2 text-left text-b1 text-fgs1"
        data-testid="resource-identity-collection"
        onclick={(event) => {
          closeCallback();
          onOpenCollection(event, collection.id);
        }}
      >
        <IdentityAvatar {collection} />
        <span class="truncate">{collection.label || "Untitled"}</span>
      </button>
      {#if !isReadOnly}
        <button
          type="button"
          class="flex items-center justify-center w-7 h-7 mr-1 rounded-md text-fgs3 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-bgs3 hover:text-fgs1"
          aria-label={`Remove from ${collection.label || "Untitled"}`}
          data-testid="resource-identity-remove"
          onclick={() => unlink(collection.id)}
        >
          <Icon icon="close" size={Size.sm} />
        </button>
      {/if}
    </div>
  {/each}
  {#if !isReadOnly}
    {#if collections.length > 0}
      <div class="h-px my-1 mx-1 bg-brs2"></div>
    {/if}
    <button
      type="button"
      class="flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-b1 text-fgs2 hover:bg-bgs2 hover:text-fgs1"
      data-testid="resource-identity-add"
      onclick={onAddRequest}
    >
      <span
        class="inline-flex shrink-0 items-center justify-center w-[22px] h-[22px] rounded-md bg-bgs3"
        ><Icon icon="plus" size={Size.xs} /></span
      >
      Add to collection…
    </button>
  {/if}
  <div class="h-px my-1 mx-1 bg-brs2"></div>
  <button
    type="button"
    class="flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-b1 text-fgs1 hover:bg-bgs2"
    data-testid="resource-identity-type"
    onclick={() => {
      closeCallback();
      onBrowseType();
    }}
  >
    <Icon icon={typeIcon} size={Size.sm} class="shrink-0" />
    <span class="flex-1 truncate">{typeLabel}</span>
    <span class="text-b3 text-fgs3">All in Library</span>
  </button>
</div>
