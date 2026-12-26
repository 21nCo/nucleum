<script lang="ts">
  import { AppStyle } from "@21n/theme/app-style";
  import AppStyleSelectorItem from "@nucleum/surfaces/settings/appearance/AppStyleSelectorItem.svelte";
  import FormControlLabelWrapper from "@21n/ui/elements/text/formLabel/FormControlLabelWrapper.svelte";
  import { Orientation } from "@21n/ui/elements/direction.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { APP_STYLE_LABELS } from "./app-style-labels";

  let {
    label = "App style",
    size = Size.md,
    selected,
    onSelect = undefined
  }: {
    label?: string;
    size?: Size.sm | Size.md;
    selected: AppStyle;
    onSelect?: ((style: AppStyle) => void) | undefined;
  } = $props();

  const styles = Object.values(AppStyle);
</script>

<FormControlLabelWrapper props={{ label, orientation: Orientation.Vertical }}>
  <div
    class={cn("text-b2 mt-2", {
      "flex flex-wrap gap-4": size === Size.md,
      "grid grid-cols-3 gap-3": size === Size.sm
    })}
    role="group"
    aria-label={label}
    data-testid="app-style-selector"
  >
    {#each styles as style (style)}
      <AppStyleSelectorItem
        {style}
        label={APP_STYLE_LABELS[style]}
        {size}
        isActive={style === selected}
        onclick={() => onSelect?.(style)}
      />
    {/each}
  </div>
</FormControlLabelWrapper>
