<script lang="ts">
  import {
    rightPanelDesign,
    type RightPanelDesign
  } from "@nucleum/features/records/right-panel-design.svelte";

  /** Reports the design a variant of the resource-panel-design slot draws. */
  let { design }: { design: RightPanelDesign } = $props();

  $effect(() => {
    rightPanelDesign.set(design);
    return () => rightPanelDesign.set("current");
  });
</script>
