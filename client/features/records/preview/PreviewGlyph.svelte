<script lang="ts">
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import type { PreviewItem } from "./record-preview.utils";

  /** The avatar of a previewed space item, or its resource icon. */
  let {
    item,
    size = Size.md,
    class: className = ""
  }: {
    item: PreviewItem;
    size?: Size.sm | Size.md | Size.lg;
    class?: string;
  } = $props();
</script>

{#if item.avatar}
  <AvatarRenderer avatar={item.avatar} {size} />
{:else}
  <Icon icon={item.icon} {size} class={cn("stroke-fgs3", className)} />
{/if}
