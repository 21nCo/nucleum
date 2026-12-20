<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import PreviewMedia from "@nucleum/features/records/preview/PreviewMedia.svelte";
  import type { PreviewImages } from "@nucleum/features/records/preview/record-preview.utils";
  import type { SpacePreview } from "./space-thumbnail.utils";

  /**
   * The leading tile of a space's list row: a small folder with the space's
   * first item peeking out, matching the grid thumbnail.
   */
  let {
    preview,
    images = {}
  }: {
    preview: SpacePreview;
    images?: PreviewImages;
  } = $props();

  const first = $derived(preview.items[0]);
</script>

<div class="relative shrink-0 w-12 h-12">
  {#if !first}
    <div
      class="flex items-center justify-center w-full h-full rounded-md bg-bgs3"
    >
      <Icon icon="combination" size={Size.md} class="stroke-fgs2" />
    </div>
  {:else}
    <div class="absolute left-0 top-1 w-5 h-2 rounded-t-sm bg-bgs4"></div>
    <div class="absolute inset-x-0 bottom-0 top-2.5 rounded-md bg-bgs4"></div>
    <div
      class="userdata absolute left-2 right-2 top-3.5 h-6 flex items-center justify-center overflow-hidden rounded-sm border border-brs2 bg-bgs3"
    >
      <PreviewMedia
        item={first}
        image={images[first.id]}
        glyphSize={Size.sm}
        class="relative w-full h-full"
      />
    </div>
    <div
      class="absolute inset-x-0 bottom-0 h-1/2 rounded-md bg-bgs3 border-t border-brs2"
    ></div>
  {/if}
</div>
