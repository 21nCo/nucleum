<script lang="ts">
  import { Size } from "@21n/ui/elements/size.enum";
  import { ResourceAccessPointState } from "@nucleum/datafn/resource.type";
  import {
    CollectionType,
    type ICollectionThumb
  } from "@nucleum/features/collections/collection.type";
  import { isDrawableAvatar } from "@21n/ui/elements/avatarPicker/avatar-code";
  import CollectionItemCount from "@nucleum/features/collections/counts/CollectionItemCount.svelte";
  import CollectionPropertyCount from "@nucleum/features/collections/counts/CollectionPropertyCount.svelte";
  import CollectionThumbnailAvatar from "@nucleum/features/collections/thumbnail/CollectionThumbnailAvatar.svelte";
  import CollectionThumbnailLabel from "@nucleum/features/collections/thumbnail/CollectionThumbnailLabel.svelte";

  /** Title row of a collection thumbnail: icon, name, star and counts. */
  let {
    item,
    itemCount = undefined,
    accessPointState = ResourceAccessPointState.DEFAULT,
    size = Size.md
  }: {
    item: ICollectionThumb;
    itemCount?: number | undefined;
    accessPointState?: ResourceAccessPointState;
    size?: Size.sm | Size.md;
  } = $props();

  /**
   * Only collections that draw an avatar or the query icon get the icon slot.
   * Stored avatars can be empty objects, which draw nothing.
   */
  const hasIcon = $derived(
    (item.type === CollectionType.TYPED &&
      isDrawableAvatar(item.avatar ?? item.typeToExtend?.avatar)) ||
      item.type === CollectionType.QUERY
  );
</script>

<div class="flex items-center gap-2 min-w-0 w-full">
  {#if hasIcon}
    <span class="userdata flex items-center justify-center shrink-0 w-6 h-6">
      <CollectionThumbnailAvatar {item} size={Size.md} />
    </span>
  {/if}
  <div class="flex flex-col min-w-0 flex-1 text-left">
    <span class="flex items-center gap-1.5 min-w-0 text-b2 font-medium text-fgs1">
      <CollectionThumbnailLabel
        {item}
        isShowAvatar={false}
        isShowStarStatus={true}
      />
    </span>
    <span class="flex gap-2 text-b3 text-fgs3">
      {#if accessPointState === ResourceAccessPointState.DEFAULT}
        <CollectionItemCount
          {item}
          count={itemCount}
          isShowLabel={true}
          isSubtle={true}
        />
      {/if}
      <CollectionPropertyCount
        {item}
        isShowLabel={size === Size.md}
        isSubtle={true}
      />
    </span>
  </div>
</div>
