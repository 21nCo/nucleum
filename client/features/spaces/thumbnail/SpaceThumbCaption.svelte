<script lang="ts">
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import type { ISpace } from "@nucleum/features/spaces/space.type";
  import {
    describeSpacePreview,
    type SpacePreview
  } from "./space-thumbnail.utils";

  /** Title row of a space thumbnail: icon, name, star and counts. */
  let {
    space,
    title,
    preview,
    isIconShown = true
  }: {
    space: ISpace;
    title: string;
    preview: SpacePreview;
    isIconShown?: boolean;
  } = $props();
</script>

<div class="flex items-center gap-2 min-w-0 w-full">
  {#if isIconShown}
    <span class="userdata flex items-center justify-center shrink-0 w-6 h-6">
      {#if space.avatar}
        <AvatarRenderer avatar={space.avatar} size={Size.md} />
      {:else}
        <Icon icon="combination" size={Size.md} class="stroke-fgs2" />
      {/if}
    </span>
  {/if}
  <div class="flex flex-col min-w-0 flex-1 text-left">
    <span class="flex items-center gap-1.5 min-w-0">
      <span class="userdata truncate text-b2 font-medium text-fgs1">{title}</span>
      {#if space.isStarred}
        <Icon icon="star" size={Size.sm} class="shrink-0 stroke-aps1 fill-aps1" />
      {/if}
    </span>
    <span class="truncate text-b3 text-fgs3">
      {describeSpacePreview(preview)}
    </span>
  </div>
</div>
