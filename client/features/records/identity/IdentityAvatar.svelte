<script lang="ts">
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import { isValidAvatar } from "@nucleum/features/records/avatar/avatar.utils";
  import {
    resolveIdentityInitial,
    type IdentityCollection
  } from "@nucleum/features/records/identity/resource-identity";

  let {
    collection,
    size = 22,
    class: className = undefined
  }: {
    collection: IdentityCollection;
    /** Tile size in px. */
    size?: number;
    class?: string;
  } = $props();
</script>

<span
  class={cn(
    "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-bgs3 text-fgs1 font-semibold",
    className
  )}
  style:width={`${size}px`}
  style:height={`${size}px`}
  style:font-size={`${Math.round(size * 0.5)}px`}
  aria-hidden="true"
>
  {#if isValidAvatar(collection.avatar)}
    <AvatarRenderer avatar={collection.avatar} size={Math.round(size * 0.72)} />
  {:else}
    {resolveIdentityInitial(collection.label)}
  {/if}
</span>
