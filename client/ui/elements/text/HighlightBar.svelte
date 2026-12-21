<script lang="ts">
  import { cn } from "@21n/ui/environment/presentation";

  /**
   * The thin bar beside a highlighted passage, in the highlight's colour, or
   * the accent colour when the passage has none.
   */
  let { color = undefined }: { color?: string | undefined } = $props();
</script>

<span
  class={cn("w-1 shrink-0 rounded-full", { "bg-aps1": !color })}
  style:background-color={color}
></span>
