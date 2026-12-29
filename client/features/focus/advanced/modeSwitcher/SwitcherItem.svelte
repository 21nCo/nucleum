<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  let {
    mode = 0,
    isActive = false,
    onclick = undefined
  }: {
    mode?: number;
    isActive?: boolean;
    onclick?: ((event: MouseEvent) => void) | undefined;
  } = $props();
</script>

<UnstyledButton
  class="flex items-center justify-center gap-2 {isActive
    ? ' rounded-b-md text-aps1'
    : ' rounded-b-md text-fgs3'}"
  style={mode == 0
    ? "border-bottom-right-radius: 0rem;"
    : "border-bottom-left-radius: 0rem;"}
  {onclick}
>
  {#if mode === 0}
    <Icon
      icon="folder"
      class={cn({
        "stroke-aps1": isActive,
        "stroke-fgs3": !isActive
      })}
    />
    Presets
  {:else}
    <Icon
      icon="clock"
      class={cn({
        "stroke-aps1": isActive,
        "stroke-fgs3": !isActive
      })}
    />
    Custom
  {/if}
</UnstyledButton>
