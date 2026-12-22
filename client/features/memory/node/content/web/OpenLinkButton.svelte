<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import { navigation } from "@nucleum/shell/navigation/navigation";

  /**
   * Opens a note's source link outside the app, such as Open in Kindle or
   * Visit. The boxed style draws it as a boxed cell, the framed styles as a
   * free-standing button; its tooltip shows the link. Without a link it
   * draws nothing, unless `isShownWithoutUrl` keeps it in its layout.
   */
  let {
    url,
    label,
    style = ButtonStyle.GHOST,
    isBoxed = undefined,
    isPreventMinWidth = false,
    isShownWithoutUrl = false,
    class: className = ""
  }: {
    /** The link to open. */
    url: string | undefined;
    label: string;
    style?: ButtonStyle;
    /** Draws the boxed cell; by default only in the boxed style. */
    isBoxed?: boolean | undefined;
    isPreventMinWidth?: boolean;
    /** Draws the button, inactive, when there is no link, such as where it anchors a header. */
    isShownWithoutUrl?: boolean;
    class?: string;
  } = $props();
</script>

{#if url || isShownWithoutUrl}
  <Button
    {label}
    icon="ph:arrow-up-right"
    {style}
    variant={ButtonVariant.PRIMARY}
    size={Size.sm}
    {isPreventMinWidth}
    isBoxed={isBoxed ?? !$shape.isFramed}
    isDisabled={!url}
    class={className}
    tooltip={url}
    onclick={() => {
      if (url) navigation.openLink(url);
    }}
  />
{/if}
