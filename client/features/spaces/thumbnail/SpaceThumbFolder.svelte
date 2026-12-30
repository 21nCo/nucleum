<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import {
    cardRadiusClass,
    elementControlShape as shape
  } from "@21n/ui/environment/control-shape";
  import type { ISpace } from "@nucleum/features/spaces/space.type";
  import PreviewGlyph from "@nucleum/features/records/preview/PreviewGlyph.svelte";
  import PreviewMedia from "@nucleum/features/records/preview/PreviewMedia.svelte";
  import SpaceThumbCaption from "./SpaceThumbCaption.svelte";
  import type { PreviewImages } from "@nucleum/features/records/preview/record-preview.utils";
  import type { SpacePreview } from "./space-thumbnail.utils";

  /**
   * Folder look: a folder with a tab, the space's first items as sheets
   * peeking out of it, and the title on the folder's front; on hover the
   * sheets rise.
   */
  let {
    space,
    title,
    preview,
    images = {},
    size = Size.md,
    isSelected = false,
    onClick = undefined
  }: {
    space: ISpace;
    title: string;
    preview: SpacePreview;
    images?: PreviewImages;
    size?: Size.sm | Size.md;
    isSelected?: boolean;
    onClick?: ((event: MouseEvent) => void) | undefined;
  } = $props();

  const sheets = $derived(preview.items.slice(0, 3));
  const sheetPlacement = [
    "left-[4%] w-[32%] top-8 -rotate-6 notouch:group-hover/space:-translate-y-3",
    "left-[34%] w-[32%] top-6 notouch:group-hover/space:-translate-y-4",
    "right-[4%] w-[32%] top-8 rotate-6 notouch:group-hover/space:-translate-y-3"
  ];
  const sheetOrder = $derived(
    sheets.length === 3 ? [0, 2, 1] : sheets.map((_, index) => index)
  );
  const folderRadius = $derived(
    $shape.isRounded ? "rounded-2xl" : $shape.isFramed ? "rounded-lg" : "rounded-md"
  );
</script>

<UnstyledButton
  class={cn(
    "userdata ph-no-capture group/space flex flex-col w-full p-2 text-left border transition-colors",
    cardRadiusClass($shape),
    size === Size.sm ? "h-44" : "h-[15.2rem]",
    isSelected
      ? "border-aps1 bg-bgs2"
      : "border-transparent notouch:hover:bg-bgs2"
  )}
  onclick={onClick}
>
  <div class="relative flex-1 min-h-0 w-full mt-3">
    <div
      class={cn(
        "absolute -top-3 left-0 w-2/5 h-6 bg-bgs4",
        $shape.isRounded ? "rounded-t-xl" : "rounded-t-md"
      )}
    ></div>
    <div class={cn("absolute inset-0 bg-bgs4 overflow-hidden", folderRadius)}>
      {#each sheetOrder as index (sheets[index].id)}
        {@const sheet = sheets[index]}
        <div
          class={cn(
            "userdata absolute h-3/4 flex flex-col gap-1.5 p-2.5 bg-bgs1 border border-brs2 shadow-xs transition-transform duration-200",
            $shape.isRounded ? "rounded-lg" : "rounded-sm",
            sheets.length === 1 ? sheetPlacement[1] : sheetPlacement[index]
          )}
        >
          {#if images[sheet.id]}
            <PreviewMedia
              item={sheet}
              image={images[sheet.id]}
              class="relative -mx-1.5 -mt-1.5 h-10 shrink-0 rounded-xs"
            />
          {:else}
            <PreviewGlyph item={sheet} size={Size.sm} />
          {/if}
          <span class="text-b4 text-fgs2 line-clamp-2 wrap-break-word">
            {sheet.label}
          </span>
        </div>
      {/each}
    </div>
    <div
      class={cn(
        "absolute inset-x-0 bottom-0 flex items-end h-1/2 px-3 pb-2.5 bg-bgs3 border-t border-brs2",
        folderRadius
      )}
    >
      <SpaceThumbCaption {space} {title} {preview} />
    </div>
  </div>
</UnstyledButton>
