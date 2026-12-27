<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import type { Snippet } from "svelte";
  import type { MouseEventHandler } from "svelte/elements";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { bg, cn } from "@21n/ui/environment/presentation";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import view from "@21n/ui/environment/view.store";

  import modalEvent from "@nucleum/shell/overlays/modal.store";
  import { elementHaptic as haptic } from "@21n/ui/environment/element-environment.store";

  let {
    text = undefined,
    parentBgIndex = 1,
    isEnabled = true,
    path = undefined,
    accessMode = undefined,
    isPreventDefault = false,
    class: classList = "",
    children = undefined,
    onclick = undefined,
    onback = undefined
  }: {
    text?: string | undefined;
    parentBgIndex?: number;
    isEnabled?: boolean;
    path?: string | undefined;
    accessMode?: AccessMode;
    isPreventDefault?: boolean;
    class?: string;
    children?: Snippet | undefined;
    onclick?: MouseEventHandler<HTMLButtonElement> | undefined;
    onback?: (() => void) | undefined;
  } = $props();
  const hasDefaultContent = $derived(!!children);
  const classes = $derived(
    cn(
      "flex items-center rounded-md",
      hasDefaultContent
        ? "gap-2 px-1"
        : "gap-0 p-1 rounded-r-md rounded-l-full active:bg-bgs2 notouch:hover:bg-bgs2",
      classList,
      {
        "cursor-pointer": isEnabled,
        "cursor-default": !isEnabled,
        [`active:${bg(parentBgIndex)}`]: isEnabled && hasDefaultContent
      }
    )
  );

  function onBack(event: MouseEvent) {
    if (!isEnabled) return;
    haptic();
    const buttonEvent = event as MouseEvent & {
      currentTarget: EventTarget & HTMLButtonElement;
    };
    if (isPreventDefault) {
      onclick?.(buttonEvent);
      onback?.();
      return;
    }
    if ($view.isConstrainedWidth && !path) {
      navigation.goBack();
    } else if (accessMode) {
      navigation.closeResource({ accessMode });
    }
    if (path) modalEvent.hide(path, "BackButton.svelte");
    onclick?.(buttonEvent);
  }
</script>

{#if hasDefaultContent && !isEnabled}
  <div class={classes}>
    {@render children?.()}
  </div>
{:else if hasDefaultContent}
  <UnstyledButton class={classes} type="button" onclick={onBack}>
    <Icon icon="chevron-left" size={Size.lg} />
    {@render children?.()}
  </UnstyledButton>
{:else}
  <Button
    class={classes}
    style={ButtonStyle.PLAIN}
    isDisabled={!isEnabled}
    ariaLabel={text ?? "Back"}
    onclick={onBack}
  >
    <span class="flex items-center text-base">
      <Icon icon="chevron-left" size={Size.sm} />
      <span class="pr-1 text-fgs1">{text ?? "Back"}</span>
    </span>
  </Button>
{/if}
