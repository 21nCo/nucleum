<script lang="ts">
  import type { HTMLInputAttributes } from "svelte/elements";

  /** Native text entry for callers that own the field's layout and events. */
  let {
    element = $bindable(),
    value = $bindable(""),
    ...attributes
  }: Omit<HTMLInputAttributes, "type" | "value"> & {
    /** Native text input for callers that manage focus. */
    element?: HTMLInputElement;
    value?: string;
  } = $props();
</script>

<input {...attributes} type="text" bind:this={element} bind:value />
