<script lang="ts">
  import { fromAction } from "svelte/attachments";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import type {
    INode,
    INodeThumb
  } from "@nucleum/features/memory/node/node.type";
  import NodeTitleLabelPart from "@nucleum/features/memory/node/title/NodeTitleLabelPart.svelte";
  import { hoverable } from "@21n/ui/actions/hover.action";
  import { cn } from "@21n/ui/environment/presentation";

  import { tooltip } from "@21n/ui/actions/popover.action";
  import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
  import view from "@21n/ui/environment/view.store";
  import RecordStarStatusFeedback from "@nucleum/features/records/RecordStarStatusFeedback.svelte";
  let {
    node,
    accessPoint = ResourceAccessPoint.BROWSER,
    isUrlOnIcon = false
  }: {
    node: INode;
    accessPoint?: ResourceAccessPoint;
    isUrlOnIcon?: boolean;
  } = $props();
  let isHovering = false;
  let isHoveringUrl = false;
  let isHoveringUrlIcon = false;

  function resolveNodeThumb() {
    return node as INodeThumb;
  }
</script>

<div
  class="flex gap-1 items-center w-full h-6 userdata"
  use:hoverable={{
    onHover: (e) => (isHovering = e)
  }}
>
  {#if !isUrlOnIcon && isHovering && node.url}
    <UnstyledButton
      class="flex items-center gap-1 text-b3 w-full hover:text-aps1 hover:underline"
      onclick={(e) => {
        e.stopPropagation();
        if (!node.url) return;
        navigation.openLink(node.url);
      }}
      {@attach fromAction(hoverable, () => ({
        onHover: (e) => (isHoveringUrl = e)
      }))}
    >
      <Icon
        icon="weblink"
        size={Size.xs}
        class={cn({
          "fill-fgs3": !isHoveringUrl,
          "fill-aps1": isHoveringUrl
        })}
      />
      <span class="truncate w-full text-left">
        {node.url}
      </span>
    </UnstyledButton>
  {:else}
    <div class="flex-1 min-w-0">
      <div class={cn("flex text-left truncate w-full text-b2 font--medium")}>
        <NodeTitleLabelPart item={resolveNodeThumb()} {accessPoint} />
      </div>
    </div>
    <span
      class="flex items-center gap-1 shrink-0"
      use:hoverable={{
        onHover: (e) => (isHoveringUrlIcon = e)
      }}
    >
      {#if node.url && !$view.isConstrainedWidth}
        {#if !isUrlOnIcon || (isUrlOnIcon && !isHoveringUrlIcon)}
          <Icon icon="weblink" class="fill-fgs3" size={Size.sm} />
        {:else if isUrlOnIcon && isHoveringUrlIcon}
          <UnstyledButton
            onclick={() => {
              if (!node.url) return;
              navigation.openLink(node.url);
            }}
            {@attach fromAction(tooltip, () => ({
              text: node.url
            }))}
          >
            <Icon icon="weblink" class="fill-aps1" size={Size.md} />
          </UnstyledButton>
        {/if}
      {/if}
      <RecordStarStatusFeedback isStarred={node.isStarred} />
    </span>
  {/if}
</div>
