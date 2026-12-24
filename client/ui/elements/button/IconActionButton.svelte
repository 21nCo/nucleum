<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";

  /**
   * A small square ghost button that shows only its icon, named by its
   * tooltip, such as Copy or Open beside a link or a passage.
   */
  let {
    icon,
    label,
    onclick,
    isAccent = false
  }: {
    icon: string;
    /** Names the action, as its tooltip and accessible label. */
    label: string;
    onclick: (event: MouseEvent) => void;
    /** Draws the icon in the accent colour, such as for an action that leaves the app. */
    isAccent?: boolean;
  } = $props();
</script>

<Button
  {icon}
  style={ButtonStyle.GHOST}
  variant={isAccent ? ButtonVariant.PRIMARY : ButtonVariant.SECONDARY}
  size={Size.sm}
  isSquare={true}
  tooltip={label}
  ariaLabel={label}
  {onclick}
/>
