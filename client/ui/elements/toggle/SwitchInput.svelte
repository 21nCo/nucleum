<script lang="ts">
  import { Orientation } from "@21n/ui/elements/direction.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import { InputStyle, type InputLabel } from "@21n/ui/elements/input/input.type";
  import { cn } from "@21n/ui/environment/presentation";
  import FormControlLabel from "@21n/ui/elements/text/formLabel/FormControlLabel.svelte";
  import FormControlLabelWrapper from "@21n/ui/elements/text/formLabel/FormControlLabelWrapper.svelte";
  import Switch from "@21n/ui/elements/toggle/Switch.svelte";
  import InputBaseElement from "@21n/ui/elements/InputBaseElement.svelte";

  let {
    label,
    style = InputStyle.PLAIN,
    checked = $bindable(false),
    size = Size.md,
    isExpanded = false,
    isStandalone = false,
    isDisabled = false,
    parentBgIndex = 1,
    onChange = undefined
  }: {
    label: InputLabel;
    style?: InputStyle;
    checked?: boolean;
    size?: Size;
    isExpanded?: boolean;
    /**
     * Keeps an expanded plain switch out of the input frame's trigger button,
     * so that the switch is its row's only control and label.
     */
    isStandalone?: boolean;
    isDisabled?: boolean;
    parentBgIndex?: number;
    onChange?: ((event: CustomEvent<boolean>) => void) | undefined;
  } = $props();
  const resolvedLabel = $derived(
    label.orientation
      ? label
      : {
          ...label,
          orientation: Orientation.Horizontal
        }
  );

  function propagateChange(nextChecked: boolean) {
    const changeEvent = new CustomEvent<boolean>("change", {
      detail: nextChecked
    });
    onChange?.(changeEvent);
  }
</script>

{#snippet toggle()}
  <Switch
    bind:on={checked}
    {size}
    ariaLabel={resolvedLabel.label}
    isShowFocusRing={isExpanded && isStandalone && style === InputStyle.PLAIN}
    onChange={(event) => {
      propagateChange(event.detail);
    }}
    {isDisabled}
  />
{/snippet}

{#if !isExpanded &&
  (resolvedLabel.orientation === Orientation.Horizontal || !resolvedLabel.orientation)}
  <button
    class={cn("flex justify-center items-center min-w-32", {
      "gap-3": size === Size.sm,
      "gap-4": size === Size.md,
      "border border-brs3 rounded-full py-1": style === InputStyle.BORDERED
    })}
    onclick={() => {
      checked = !checked;
      propagateChange(checked);
    }}
  >
    {@render toggle()}
    <FormControlLabel
      props={resolvedLabel}
      isCursorPointer={true}
      isWrapText={isExpanded}
    />
  </button>
{:else if isStandalone && style === InputStyle.PLAIN}
  <FormControlLabelWrapper props={resolvedLabel} isTextOnly={true}>
    <div
      class={cn("flex items-center gap-1 rounded-md", {
        "w-full":
          (resolvedLabel.orientation === Orientation.Vertical &&
            !resolvedLabel.isShrink) ||
          !resolvedLabel.label
      })}
    >
      {@render toggle()}
    </div>
  </FormControlLabelWrapper>
{:else}
  <InputBaseElement {style} label={resolvedLabel} {parentBgIndex}>
    {@render toggle()}
  </InputBaseElement>
{/if}
