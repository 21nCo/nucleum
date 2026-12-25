<script lang="ts">
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import { keepSpaceKey } from "@nucleum/features/focus/advanced/presets/keep-space-key";
  import Presets from "@nucleum/features/focus/advanced/presets/Presets.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import {
    ButtonStyle,
    ButtonVariant
  } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";

  import { PointronAction } from "@nucleum/client/config/focus-action.enum";
  function showEditor(id: string = "") {
    requireCommandHost().runAction(PointronAction.EDIT_PRESET, {
      componentParams: { id }
    });
  }
  function handleEdit(event: any) {
    if (!event.detail?.id) return;
    showEditor(event.detail.id);
  }
</script>

<div
  class="-mx-px w-[calc(100%+2px)] h-full overflow-y-auto flex flex-col gap-2 dp:gap-3 p-px"
>
  <Presets isInEditMode={true} onEdit={handleEdit} isSettingsContext={true} />
  <div
    role="presentation"
    class="flex shrink-0 self-center"
    onkeydown={keepSpaceKey}
  >
    <Button
      onclick={() => showEditor()}
      type={ButtonVariant.PRIMARY}
      style={ButtonStyle.OUTLINED}
      size={Size.sm}
      label="Add new preset"
      icon="plus"
    />
  </div>
</div>
