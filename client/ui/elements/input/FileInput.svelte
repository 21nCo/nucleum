<script lang="ts">
  import type { HTMLInputAttributes } from "svelte/elements";

  let {
    element = $bindable(),
    files = $bindable(),
    ...attributes
  }: Omit<HTMLInputAttributes, "type" | "value" | "files"> & {
    /** Native input for callers that open or reset the picker. */
    element?: HTMLInputElement | null;
    files?: FileList | null;
  } = $props();
</script>

<input {...attributes} type="file" bind:this={element} bind:files />
