<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import type { IBlockBrowserItem } from "@nucleum/features/memory/markdown/blockBrowser/blockBrowser.type";
  let {
    item,
    onSelect = undefined
  }: {
    item: IBlockBrowserItem;
    onSelect?: ((type: IBlockBrowserItem["type"]) => void) | undefined;
  } = $props();
</script>

<UnstyledButton
  class="flex flex-col gap-2 items-center bg-bgs3 hover:bg-bgs4 rounded-md p-2 h-fit"
  onclick={() => {
    onSelect?.(item.type);
  }}
>
  <Icon icon={item.icon} />
  <span class="text-b3 text-fgs2 whitespace-nowrap">
    {item.label}
  </span>
</UnstyledButton>
