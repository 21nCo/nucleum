<script lang="ts">
  import type { HTMLButtonAttributes } from "svelte/elements";
  import UnstyledButton from "./UnstyledButton.svelte";

  /** A visible text label, with appearance supplied by the caller's classes. */
  type Props = Pick<HTMLButtonAttributes, "class" | "disabled" | "onclick"> & {
    label: string;
  };

  let { label, class: className, disabled, onclick }: Props = $props();
</script>

<UnstyledButton type="button" class={className} {disabled} {onclick}>{label}</UnstyledButton>
