<script lang="ts">
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import ResourceThumbnailBase from "@nucleum/features/records/ResourceThumbnailBase.svelte";
  import {
    ResourceAccessPoint,
    ResourceAccessPointState
  } from "@nucleum/datafn/resource.type";
  import { Arrangement } from "@21n/ui/elements/direction.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import { resolveTargetLabel } from "@nucleum/features/spaces/space.utils";
  import type { ISpace } from "@nucleum/features/spaces/space.type";
  import { resolveSpaceContextMenu } from "@nucleum/features/spaces/space.actions";
  import { previewRecords } from "@nucleum/features/records/preview/preview-records";
  import { resolveHostVisibility } from "@nucleum/shell/rightPanel/right-panel-visibility";
  import {
    pluralize,
    resolvePreviewAvatar,
    resolvePreviewImage
  } from "@nucleum/features/records/preview/record-preview.utils";
  import SpaceThumbFolder from "./SpaceThumbFolder.svelte";
  import SpaceLeadingTile from "./SpaceLeadingTile.svelte";
  import { resolveSpacePreview } from "./space-thumbnail.utils";

  let {
    item = $bindable(),
    arrangement = Arrangement.LIST,
    size = Size.md,
    accessPoint = ResourceAccessPoint.BROWSER,
    accessPointState = ResourceAccessPointState.DEFAULT,
    onClick = undefined
  }: {
    item: ISpace;
    arrangement?: Arrangement;
    size?: Size.sm | Size.md;
    accessPoint?: ResourceAccessPoint;
    accessPointState?: ResourceAccessPointState;
    onClick?: ((event: MouseEvent) => void) | undefined;
  } = $props();

  const isVisible = resolveHostVisibility();
  let isSelected = $state(false);
  let isGrid = $derived(
    arrangement === Arrangement.GRID || arrangement === Arrangement.MASONRY
  );
  /** Only as many items as the layout shows: three sheets, or one tile. */
  let storedPreview = $derived(
    resolveSpacePreview(item?.items ?? [], isGrid ? 3 : 1)
  );
  let previewIdsKey = $derived(
    storedPreview.items
      .map((previewItem) => previewItem.resourceId)
      .filter((id): id is string => !!id)
      .join(",")
  );
  let records = $derived(
    previewRecords(previewIdsKey ? previewIdsKey.split(",") : [], isVisible)
  );
  /** The loaded records' current names and avatars, over the stored ones. */
  let preview = $derived({
    ...storedPreview,
    items: storedPreview.items.map((previewItem) => {
      const record = previewItem.resourceId
        ? $records[previewItem.resourceId]
        : undefined;
      if (!record) return previewItem;
      return {
        ...previewItem,
        label: resolveTargetLabel(record) ?? previewItem.label,
        avatar: resolvePreviewAvatar(record.avatar) ?? previewItem.avatar
      };
    })
  });
  let images = $derived(
    Object.fromEntries(
      preview.items.map((previewItem) => [
        previewItem.id,
        previewItem.resourceId
          ? resolvePreviewImage($records[previewItem.resourceId])
          : undefined
      ])
    )
  );
  let title = $derived(item?.label?.trim() || "Untitled space");
</script>

<ResourceThumbnailBase
  menuResolver={resolveSpaceContextMenu}
  {item}
  {accessPoint}
  {arrangement}
  bind:isSelected
>
  {#if isGrid}
    <div class="contents" data-access-point-state={accessPointState}>
      <SpaceThumbFolder
        space={item}
        {title}
        {preview}
        {images}
        {size}
        {isSelected}
        {onClick}
      />
    </div>
  {:else if arrangement === Arrangement.LIST}
    <UnstyledButton
      type="button"
      class="userdata ph-no-capture flex items-center gap-3 w-full h-20 rounded-md bg-bgs2 border border-transparent hover:border-bgs3 p-3 text-left"
      data-access-point-state={accessPointState}
      onclick={onClick}
    >
      <SpaceLeadingTile {preview} {images} />
      <div class="flex flex-col flex-grow gap-1 overflow-hidden">
        <div class="userdata flex items-center gap-2">
          {#if item?.avatar}
            <AvatarRenderer avatar={item.avatar} size={Size.sm} />
          {/if}
          <span class="truncate text-b2 font-medium">{title}</span>
          {#if item?.isStarred}
            <Icon icon="star" size={Size.sm} class="stroke-aps1 fill-aps1" />
          {/if}
        </div>
        {#if item?.description}
          <span class="userdata text-b3 text-fgs3 truncate">
            {item.description}
          </span>
        {/if}
        <div class="flex gap-3 text-b3 text-fgs3">
          <span>{pluralize(preview.itemCount, "resource")}</span>
          {#if preview.sectionCount > 0}
            <span>{pluralize(preview.sectionCount, "section")}</span>
          {/if}
        </div>
      </div>
    </UnstyledButton>
  {/if}
</ResourceThumbnailBase>
