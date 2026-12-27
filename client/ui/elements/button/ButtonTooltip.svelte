<script lang="ts">
  import { Size } from "@21n/ui/elements/size.enum";
  import ShortcutText from "@21n/ui/elements/text/ShortcutText.svelte";
  import type { IKeyboardShortcut } from "@21n/ui/elements/keyboard/shortcut.type";
  import { fade } from "svelte/transition";

    let {
    tooltip,
    shortcut = undefined,
    size = Size.md,
    parentBgIndex = 1,
    isAllowTextWrap = false,
  }: {
    tooltip: string;
    shortcut?: string | IKeyboardShortcut | undefined;
    size?: Size.sm | Size.md;
    parentBgIndex?: number;
    /** Lets long labels wrap inside the tooltip. */
    isAllowTextWrap?: boolean;
  } = $props();

  
  
  
</script>

<div
  class="flex items-center gap-2 px-3 py-1.5 text-b3 bg-fgs2 text-bgs1"
  in:fade={{ duration: 300 }}
>
  <div
    class={isAllowTextWrap
      ? "max-w-64 whitespace-normal wrap-anywhere"
      : "whitespace-nowrap"}
  >
    {tooltip}
  </div>
  {#if shortcut}
    <div class="border border-brs3 rounded-md">
      <ShortcutText {shortcut} {size} {parentBgIndex} isPlainText={true} />
    </div>
  {/if}
</div>
