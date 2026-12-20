<script lang="ts">
  import FileView from "@21n/ui/compositions/files/FileView.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import ImagePreview from "@nucleum/features/memory/node/content/ImagePreview.svelte";
  import CoverRenderer from "@nucleum/features/records/cover/CoverRenderer.svelte";
  import PreviewGlyph from "./PreviewGlyph.svelte";
  import type {
    PreviewImage,
    PreviewItem
  } from "./record-preview.utils";

  /**
   * A previewed item's image filling its box (the caller positions the box:
   * `relative` or `absolute`), or its emoji or icon when it
   * has no image.
   */
  let {
    item,
    image,
    glyphSize = Size.md,
    class: className = ""
  }: {
    item: PreviewItem;
    image: PreviewImage | undefined;
    glyphSize?: Size.sm | Size.md | Size.lg;
    class?: string;
  } = $props();

  const imageClass = "absolute inset-0 w-full h-full object-cover";
</script>

{#if image}
  <div class={cn("userdata overflow-hidden bg-bgs3", className)}>
    {#if image.kind === "cover"}
      <CoverRenderer cover={image.cover} isLazyLoad={true} class={imageClass} />
    {:else if image.kind === "file"}
      <FileView
        file={image.file}
        isLazyLoad={true}
        isHideControls={true}
        isUseThumbnailIfAvailable={true}
        isApplyBgColor={false}
        class={imageClass}
      />
    {:else if image.kind === "fileId"}
      <FileView
        id={image.id}
        isLazyLoad={true}
        isHideControls={true}
        isUseThumbnailIfAvailable={true}
        isApplyBgColor={false}
        class={imageClass}
      />
    {:else}
      {#key image.src}
        <ImagePreview src={image.src} class={imageClass} />
      {/key}
    {/if}
  </div>
{:else}
  <PreviewGlyph {item} size={glyphSize} />
{/if}
