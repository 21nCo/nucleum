<script lang="ts">
  import { cn } from "@21n/ui/environment/presentation";
  import { tooltip } from "@21n/ui/actions/popover.action";

  let {
    headingBlocks,
    scrollToHeading,
    currentId = undefined
  }: {
    headingBlocks: any[];
    scrollToHeading: (e: MouseEvent, id: string) => void;
    /** The section being read. */
    currentId?: string;
  } = $props();
</script>

{#each headingBlocks as block}
  {@const isCurrent = block.id === currentId}
  <a
    href="#{block.id}"
    onclick={(e) => scrollToHeading(e, block.id)}
    aria-current={isCurrent ? "location" : undefined}
    class={cn("flex items-center gap-1 text-b2 truncate py-1.5 rounded-md", {
      "bg-bgs2 text-aps1": isCurrent,
      "text-fgs3 hover:bg-bgs2 hover:text-fgs1": !isCurrent
    })}
    style="padding-left: {block.HEADING > 0 ? block.HEADING * 20 : 4}px;"
    use:tooltip={{
      isEnableOnlyOnTruncate: true,
      isPlainText: true,
      text: block.content
    }}
  >
    <span
      class={cn(
        "bg-aps1 min-w-1.5 h-1.5 flex justify-center items-center rounded-full",
        { "opacity-0": !isCurrent }
      )}
    ></span>
    <span>
      {block.content}
    </span>
  </a>
{/each}
