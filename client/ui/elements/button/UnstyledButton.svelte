<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";

  /** For controls whose appearance and layout are supplied by their caller. */
  let {
    children,
    ref = $bindable(),
    ...attributes
  }: HTMLButtonAttributes & {
    children?: Snippet;
    ref?: HTMLButtonElement;
  } = $props();
</script>

<button {...attributes} bind:this={ref}>
  {@render children?.()}
</button>
