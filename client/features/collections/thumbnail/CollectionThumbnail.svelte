<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { resolveCollectionContextMenu } from "../collection.store";
  import { Arrangement } from "@21n/ui/elements/direction.enum";
  import { type ICollectionThumb } from "@nucleum/features/collections/collection.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import {
    ResourceAccessPoint,
    ResourceAccessPointState
  } from "@nucleum/datafn/resource.type";
  import ResourceThumbnailBase from "@nucleum/features/records/ResourceThumbnailBase.svelte";
  import CollectionPropertyCount from "@nucleum/features/collections/counts/CollectionPropertyCount.svelte";
  import CollectionItemCount from "@nucleum/features/collections/counts/CollectionItemCount.svelte";
  import CollectionThumbnailLabel from "@nucleum/features/collections/thumbnail/CollectionThumbnailLabel.svelte";
  import CollectionThumbnailAvatar from "@nucleum/features/collections/thumbnail/CollectionThumbnailAvatar.svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import PreviewStackCard from "@nucleum/features/records/preview/PreviewStackCard.svelte";
  import CollectionThumbCaption from "./CollectionThumbCaption.svelte";
  import { collectionPreview } from "./collection-preview";
  import { resolveHostVisibility } from "@nucleum/shell/rightPanel/right-panel-visibility";
  let {
    item: itemProp,
    arrangement = Arrangement.LIST,
    size = Size.md,
    accessPoint = ResourceAccessPoint.BROWSER,
    accessPointState = ResourceAccessPointState.DEFAULT,
    itemCount = undefined,
    onClick = undefined
  }: {
    item?: ICollectionThumb;
    arrangement?: Arrangement;
    size?: Size.sm | Size.md;
    accessPoint?: ResourceAccessPoint;
    accessPointState?: ResourceAccessPointState;
    itemCount?: number | undefined;
    onClick?: ((event: MouseEvent) => void) | undefined;
  } = $props();
  const isVisible = resolveHostVisibility();
  let item = $state<ICollectionThumb | undefined>(itemProp);
  let isSelected = $state(false);
  let isGrid = $derived(
    arrangement === Arrangement.GRID || arrangement === Arrangement.MASONRY
  );
  /** Rebuilt only when the collection or its resource changes, not on every edit. */
  let previewId = $derived(isGrid ? item?.id?.toString() : undefined);
  let previewResource = $derived(item?.resource ?? Resource.node);
  let previewStore = $derived(
    collectionPreview(previewId, isVisible, previewResource)
  );
  let preview = $derived($previewStore);

  $effect(() => {
    item = itemProp;
  });
</script>

{#snippet caption()}
  {#if item}
    <CollectionThumbCaption {item} {itemCount} {accessPointState} {size} />
  {/if}
{/snippet}

{#if item}
  <ResourceThumbnailBase
    menuResolver={resolveCollectionContextMenu}
    {item}
    {accessPoint}
    {arrangement}
    bind:isSelected
  >
    {#if isGrid}
      <PreviewStackCard
        items={preview.items}
        isLoading={preview.isLoading}
        isFailed={preview.isFailed}
        images={preview.images}
        cover={item?.cover || undefined}
        emptyText="Empty"
        {caption}
        {size}
        {isSelected}
        {onClick}
      />
    {:else if arrangement === Arrangement.LIST}
      <UnstyledButton
        class="userdata ph-no-capture flex items-center h-16 gap-3 w-full rounded-md bg-bgs2 border border-transparent hover:border-bgs2 p-3"
        onclick={onClick}
      >
        <CollectionThumbnailAvatar {item} size={Size.lg} />
        <div class="flex flex-col gap-1 flex-grow">
          <div class="flex items-center gap-2 text-b2">
            <CollectionThumbnailLabel
              {item}
              isShowAvatar={false}
              isShowStarStatus={accessPoint !== ResourceAccessPoint.BROWSER}
            />
            <span class="flex gap-1">
              {#if accessPointState === ResourceAccessPointState.DEFAULT}
                <CollectionItemCount
                  {item}
                  count={itemCount}
                  isShowLabel={true}
                />
              {/if}
              <CollectionPropertyCount {item} isShowLabel={false} />
            </span>
          </div>
          {#if item.description}
            <span class="text-b3 text-fgs3 truncate text-left">
              {item.description}
            </span>
          {/if}
        </div>
      </UnstyledButton>
    {/if}
  </ResourceThumbnailBase>
{/if}
