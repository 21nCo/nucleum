<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";

  /** For controls whose appearance and layout are supplied by their caller. */
  let {
    children,
    ...attributes
  }: HTMLButtonAttributes & { children?: Snippet } = $props();
</script>

<button {...attributes}>
  {@render children?.()}
</button>
