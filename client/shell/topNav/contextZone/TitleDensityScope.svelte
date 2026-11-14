<script lang="ts">
  import type { Snippet } from "svelte";
  import {
    setTitleDensity,
    type TitleDensity
  } from "@nucleum/shell/topNav/contextZone/title-density";

  let {
    density,
    children
  }: {
    density: TitleDensity;
    children: Snippet;
  } = $props();

  setTitleDensity(() => density);
</script>

{@render children()}
