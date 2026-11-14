<svelte:options runes={true} />

<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";

  let {
    onDone,
    size = Size.sm
  }: {
    /** Leaves the resource's edit mode. */
    onDone: () => void;
    /** Small in the top bar; extra small inside a side panel's header. */
    size?: Size.xs | Size.sm;
  } = $props();
</script>

<Button
  label="Done"
  icon="check"
  {size}
  variant={ButtonVariant.PRIMARY}
  isPreventMinWidth={true}
  ariaLabel="Done, exit edit mode"
  testId="context-zone-edit-done"
  onclick={() => onDone()}
/>
