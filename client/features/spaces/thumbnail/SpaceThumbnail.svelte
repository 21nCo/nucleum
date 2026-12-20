<script lang="ts">
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import ResourceThumbnailBase from "@nucleum/features/records/ResourceThumbnailBase.svelte";
  import {
    ResourceAccessPoint,
    ResourceAccessPointState
  } from "@nucleum/datafn/resource.type";
  import { Arrangement } from "@21n/ui/elements/direction.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import { countNavItems } from "@nucleum/features/spaces/space.utils";
  import type { ISpace } from "@nucleum/features/spaces/space.type";
  import { resolveSpaceContextMenu } from "@nucleum/features/spaces/space.actions";
  import { previewRecords } from "@nucleum/features/records/preview/preview-records";
  import {
    pluralize,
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

  let isSelected = $state(false);
  let preview = $derived(resolveSpacePreview(item?.items ?? []));
  let isGrid = $derived(
    arrangement === Arrangement.GRID || arrangement === Arrangement.MASONRY
  );
  let previewIdsKey = $derived(
    preview.items
      .map((previewItem) => previewItem.resourceId)
      .filter((id): id is string => !!id)
      .join(",")
  );
  let records = $derived(
    previewRecords(previewIdsKey ? previewIdsKey.split(",") : [])
  );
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
  let counts = $derived(countNavItems(item?.items ?? []));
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
    <button
      class="flex items-center gap-3 w-full h-20 rounded-md bg-bgs2 border border-transparent hover:border-bgs3 p-3 text-left"
      data-access-point-state={accessPointState}
      onclick={onClick}
    >
      <SpaceLeadingTile {preview} {images} />
      <div class="flex flex-col flex-grow gap-1 overflow-hidden">
        <div class="flex items-center gap-2">
          {#if item?.avatar}
            <AvatarRenderer avatar={item.avatar} size={Size.sm} />
          {/if}
          <span class="truncate text-b2 font-medium">{title}</span>
          {#if item?.isStarred}
            <Icon icon="star" size={Size.sm} class="stroke-aps1 fill-aps1" />
          {/if}
        </div>
        {#if item?.description}
          <span class="text-b3 text-fgs3 truncate">
            {item.description}
          </span>
        {/if}
        <div class="flex gap-3 text-b3 text-fgs3">
          <span>{pluralize(counts.resources, "resource")}</span>
          {#if counts.sections > 0}
            <span>{pluralize(counts.sections, "section")}</span>
          {/if}
        </div>
      </div>
    </button>
  {/if}
</ResourceThumbnailBase>
