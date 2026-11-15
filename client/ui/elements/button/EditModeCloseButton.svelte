<svelte:options runes={true} />

<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";

  let {
    onClose,
    placement = "bottom"
  }: {
    /** Leaves edit mode. */
    onClose: () => void;
    /**
     * `bottom` floats at the bottom centre of the nearest positioned
     * container, `attached` closes off the bottom of a floating bar, and
     * `top-bar` floats at the end of the top bar's context zone.
     */
    placement?: "bottom" | "attached" | "top-bar";
  } = $props();
</script>

{#snippet button(className: string, testId: string)}
  <button
    type="button"
    class={cn(
      "flex gap-1 items-center justify-center bg-ass1 text-abg hover:brightness-110",
      className
    )}
    data-testid={testId}
    onclick={() => onClose()}
  >
    <Icon icon="cross" size={Size.sm} class="text-abg" />
    <span>Close edit mode</span>
  </button>
{/snippet}

{#if placement === "bottom"}
  <div class="absolute bottom-0 inset-x-0 mx-auto w-fit z-10">
    {@render button("px-6 h-11 min-h-11 rounded-t-md", "edit-mode-close")}
  </div>
{:else if placement === "attached"}
  {@render button("w-full h-11 min-h-11 rounded-b-md", "edit-mode-close")}
{:else}
  {@render button(
    // Sized like the top bar's close button: a full-height cell in Boxed, a control in framed styles.
    "h-full px-4 text-b2 shrink-0 app-framed:h-10 app-framed:rounded-[var(--app-control-radius)] app-framed:shadow-sm",
    "top-bar-edit-mode-close"
  )}
{/if}
