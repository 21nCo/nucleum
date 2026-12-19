<script lang="ts">
  import { ActionType } from "@nucleum/client/config/action.type";
  import { generateCmdType } from "@nucleum/surfaces/commandBar/command-kind";
  import { renderMdAsHtml } from "@21n/ui/elements/markdown/markdown.utils";
  import type { ICommandAction } from "@nucleum/surfaces/commandBar/cmd.type";
  import ResultItem from "@nucleum/surfaces/commandBar/ResultItem.svelte";
  let {
    search = "",
    action,
    isActive = false,
    index,
    onclick = void 0
  }: {
    search?: string;
    action: ICommandAction;
    isActive?: boolean;
    index: number;
    onclick?: (event: MouseEvent) => void;
  } = $props();

  const label = $derived.by(() =>
    search && action?.cmdLabel?.toLowerCase()?.includes(search.toLowerCase())
      ? action?.cmdLabel.replace(
          new RegExp(search, "gi"),
          (matched: string) => `**${matched}**`
        )
      : action?.cmdLabel
  );
</script>

<ResultItem {isActive} {index} {onclick} testId="super-bar-command">
  <div class="flex min-w-0 flex-1">
    {#if action.type === ActionType.PAGE}
      Go to{#if search}&nbsp;{/if}
    {/if}
    <!-- {@html label} -->
    {@html renderMdAsHtml(label, {
      isIncludeSpaces: true
    })}
  </div>
  <div class="bg-bgs2 rounded-md text-b3 text-fgs2 px-2 py-1">
    {generateCmdType(action?.type)}
  </div>
</ResultItem>
