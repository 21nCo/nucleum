<script lang="ts">
  import { fromAction } from "svelte/attachments";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { tooltip } from "@21n/ui/actions/popover.action";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { Size } from "@21n/ui/elements/size.enum";

  let {
    label,
    onRemove
  }: {
    /** Name of the card the button sits on. */
    label: string;
    onRemove: () => void;
  } = $props();

  const hint = "Remove from space";
  const hintId = $props.id();
</script>

<UnstyledButton
  type="button"
  class="absolute -top-2 -left-2 z-10 flex items-center justify-center w-7 h-7 rounded-full border border-brs2 bg-bgs1 shadow-sm notouch:hover:bg-bgs2"
  aria-label={`Remove ${label}`}
  aria-describedby={hintId}
  {@attach fromAction(tooltip, () => ({
    text: hint,
    isPerPointer: true,
    direction: Placement.Bottom
  }))}
  data-testid="space-wall-remove"
  onclick={(event) => {
    event.stopPropagation();
    onRemove();
  }}
>
  <Icon icon="trash" size={Size.sm} class="stroke-ars1" />
</UnstyledButton>
<span id={hintId} hidden>{hint}</span>
