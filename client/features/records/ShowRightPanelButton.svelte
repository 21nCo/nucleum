<script lang="ts">
  import BoxButton from "@21n/ui/elements/button/BoxButton.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { setRightPanelCollapsed } from "@nucleum/features/records/right-panel-collapse";
</script>

<div
  class="absolute top-0 right-0 z-10 flex items-center justify-center w-10 h-10"
  data-testid="resource-panel-show"
>
  <BoxButton
    icon="ph:sidebar"
    tooltip="Show right panel"
    ariaLabel="Show right panel"
    size={Size.sm}
    onclick={() => setRightPanelCollapsed(false)}
  />
</div>
