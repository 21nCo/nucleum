<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { fromAction } from "svelte/attachments";
  import { tooltip } from "@21n/ui/actions/popover.action";
  import { cn } from "@21n/ui/environment/presentation";
  import type { IPropertyConfigOption } from "@nucleum/features/collections/properties/property.type";
  let {
    option,
    value = null,
    onclick = undefined
  }: {
    option: IPropertyConfigOption;
    value?: string | string[] | null;
    onclick?: ((event: MouseEvent) => void) | undefined;
  } = $props();
  let isActive = $derived(Array.isArray(value)
    ? value.includes(option.id)
    : value === option.id);
</script>

<UnstyledButton
  class={cn("px-2 py-1.5 rounded-md border text-h4", {
    "bg-aps3 border-aps1": isActive,
    "border-brs2 hover:bg-bgs2": !isActive
  })}
  {onclick}
  {@attach fromAction(tooltip, () => ({
    text: option.label
  }))}
>
  {option.icon}
</UnstyledButton>
