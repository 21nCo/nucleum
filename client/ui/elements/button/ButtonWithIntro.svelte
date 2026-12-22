<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import type { TransitionConfig } from "svelte/transition";

  /** Native button with the caller's styling and a local Svelte intro. */
  let {
    children,
    element = $bindable(),
    intro,
    ...attributes
  }: HTMLButtonAttributes & {
    children?: Snippet;
    element?: HTMLButtonElement;
    intro: (node: HTMLButtonElement) => TransitionConfig;
  } = $props();
</script>

<button {...attributes} bind:this={element} in:intro>
  {@render children?.()}
</button>
