<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  let {
    isFocusing = false,
    isHint = false,
    onclick = undefined
  }: {
    isFocusing?: boolean;
    isHint?: boolean;
    onclick?: ((event: MouseEvent) => void) | undefined;
  } = $props();
</script>

{#if isHint}
  <UnstyledButton class="h-3 w-3 rounded-full border-2 border-dotted border-fgs4"
  ></UnstyledButton>
{:else}
  <UnstyledButton
    class={cn(
      "h-4 w-4 rounded-full border-2 border-dotted hover:border-aps1 hover:border-2 hover:border-solid",
      {
        "border-aps1": isFocusing,
        "border-fgs3": !isFocusing
      }
    )}
    onclick={(event) => {
      event.stopPropagation();
      onclick?.(event);
    }}
  />
{/if}
