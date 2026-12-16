<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { setRightPanelCollapsed } from "@nucleum/features/records/right-panel-collapse";
</script>

<div class="absolute top-2 right-2 z-10" data-testid="resource-panel-show">
  <Button
    icon="ph:sidebar"
    class="-scale-x-100"
    tooltip="Show right panel"
    ariaLabel="Show right panel"
    size={Size.sm}
    style={ButtonStyle.PLAIN}
    onclick={() => setRightPanelCollapsed(false)}
  />
</div>
