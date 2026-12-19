<script lang="ts">
  import type { HTMLButtonAttributes } from "svelte/elements";

  /** Native button attributes plus the visible text label. */
  type Props = Omit<HTMLButtonAttributes, "children"> & { label: string };

  let { label, type = "button", ...attributes }: Props = $props();
</script>

<button {...attributes} {type}>{label}</button>
