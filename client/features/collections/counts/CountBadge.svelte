<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";

  let {
    count = 0,
    label = undefined,
    icon = undefined,
    isSubtle = false
  }: {
    count?: number;
    label?: string | undefined;
    icon?: string | undefined;
    /** A lighter badge for busy surfaces such as thumbnails. */
    isSubtle?: boolean;
  } = $props();
  let fullLabel = $derived(
    `${count > 99 ? "99+" : count.toString()}${label ? ` ${label}` : ""}`
  );
</script>

<span
  class={cn(
    "flex items-center justify-center gap-1 px-1 py-0.5 rounded-md min-w-6",
    isSubtle ? "bg-bgs3/40" : "bg-bgs3"
  )}
>
  {#if icon}
    <Icon {icon} size={Size.sm} class="stroke-fgs3" />
  {/if}
  <span class={cn("text-b3", isSubtle ? "text-fgs3" : "text-fgs2")}>
    {fullLabel}
  </span>
</span>
