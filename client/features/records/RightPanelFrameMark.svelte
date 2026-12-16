<script lang="ts">
  import {
    rightPanelFrame,
    type RightPanelFrame
  } from "@nucleum/features/records/right-panel-frame";

  /** Reports the frame a variant of the resource-panel-frame slot draws. */
  let { frame }: { frame: RightPanelFrame } = $props();

  $effect(() => {
    rightPanelFrame.set(frame);
    return () => rightPanelFrame.set("line");
  });
</script>
