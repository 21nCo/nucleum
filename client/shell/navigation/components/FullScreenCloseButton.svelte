<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import { tooltip } from "@21n/ui/actions/popover.action";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import modalEvent from "@nucleum/shell/overlays/modal.store";

  import view from "@21n/ui/environment/view.store";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  let {
    path = undefined,
    accessMode = undefined,
    isFloat = false,
    style = ButtonVariant.SECONDARY
  }: {
    path?: string | undefined;
    accessMode?: AccessMode;
    isFloat?: boolean;
    style?: ButtonVariant;
  } = $props();

  /**
   * If true, the button will be fully rounded and floating with a margin from the edges. Otherwise, it will stick to the top right corner.
   */
</script>

<!-- TODO - watch - changing z-[1000] to z-40 as this is showing close button on top of resource modal when something is in split screen inline -->
<div
  class={cn(
    "absolute w-10 h-10 bg-ars1 opacity-70 hover:opacity-100 z-40 top-0 right-0 cw:mt-12",
    {
      "rounded-full m-3": isFloat,
      "m-0 rounded-bl-md": !isFloat,
      "bg-bgs2 border border-brs3": style === ButtonVariant.SECONDARY,
      "bg-ars1": style === ButtonVariant.DANGER
    }
  )}
  use:tooltip={{
    text: "Close",
    direction: Placement.Left
  }}
>
  <Button
    style={ButtonStyle.PLAIN}
    ariaLabel="Close"
    class="h-full"
    isExpandToFullWidth={true}
    isRound={isFloat}
    onclick={() => {
      if ($view.isConstrainedWidth && !path) navigation.goBack();
      if (accessMode) navigation.closeResource({ accessMode });
      if (path) modalEvent.hide(path, "ModalCloseButton.svelte");
    }}
  >
    <Icon
      icon="cross"
      class={cn({
        "stroke-bgs1": style === ButtonVariant.DANGER,
        "stroke-fgs1": style === ButtonVariant.SECONDARY
      })}
    />
  </Button>
</div>
