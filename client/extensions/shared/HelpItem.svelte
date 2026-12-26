<script lang="ts">
  import { fromAction } from "svelte/attachments";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import type { MouseEventHandler } from "svelte/elements";
  import { hoverable } from "@21n/ui/actions/hover.action";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";

  let {
    label,
    icon,
    isAwayAction = false,
    onclick = undefined
  }: {
    label: string;
    icon: string;
    isAwayAction?: boolean;
    onclick?: MouseEventHandler<HTMLButtonElement> | undefined;
  } = $props();

  let isHovered: boolean = false;
</script>

<UnstyledButton
  class="flex gap-2 items-center justify-between grow rounded-md h-16 p-3 bg-bgs2 border border-transparent hover:border-brs3 transition-all duration-300 hover:bg-bgs3"
  onclick={onclick}
  {@attach fromAction(hoverable, () => ({
    onHover: (val) => {
      isHovered = val;
    }
  }))}
>
  <div class="flex gap-2 items-center">
    <Icon {icon} />
    <div class="text-left">{label}</div>
  </div>
  {#if isAwayAction && isHovered}
    <Icon icon="weblink" size={Size.sm} />
  {/if}
</UnstyledButton>
