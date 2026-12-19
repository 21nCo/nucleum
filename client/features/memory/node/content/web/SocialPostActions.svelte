<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import { type IButtonParams } from "@21n/ui/elements/button/button.type";
  import ButtonGroup from "@21n/ui/elements/button/ButtonGroup.svelte";
  import { Size } from "@21n/ui/elements/size.enum";

  import { type INode } from "@nucleum/features/memory/node/node.type";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import { resolveCopyablePostText } from "@nucleum/features/memory/node/content/web/social/social-widgets";
  import { properCase } from "@21n/shared-utils/text.utils";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";

  /**
   * How the actions row draws:
   * - boxed: the boxed style's row, full width under the panel tabs, cells
   *   split by dividers;
   * - outlined: two outlined buttons side by side;
   * - soft: equal filled buttons without borders;
   * - primary: the open action as a filled button, copy as an icon beside it;
   * - chips: small icon and label chips, left aligned.
   */
  type ActionsLook = "boxed" | "outlined" | "soft" | "primary" | "chips";

  let { node, look = "boxed" }: { node: INode; look?: ActionsLook } = $props();
  let hasPermanentCopy = $derived(!!resolveCopyablePostText(node));

  function resolveOpenInButtonLabel() {
    let suffix = "";
    if (node.contentType === NodeType.TWEET) suffix = "Twitter";
    else if (
      node.contentType === NodeType.INSTAGRAM_POST ||
      node.contentType === NodeType.INSTAGRAM_REEL
    )
      suffix = "Instagram";
    else suffix = properCase(node.contentType.split("_POST")[0]);
    return `Open on ${suffix}`;
  }

  async function copyTextContent() {
    const text = resolveCopyablePostText(node);
    if (text) {
      await navigator.clipboard.writeText(text);
      toasts.success("Text copied to clipboard");
    }
  }

  let buttons = $derived([
    ...(hasPermanentCopy
      ? [
          {
            label: "Copy text content",
            icon: "copy",
            size: Size.sm,
            callback: async (e: MouseEvent) => {
              e.stopPropagation();
              await copyTextContent();
            }
          } as IButtonParams
        ]
      : []),
    {
      label: resolveOpenInButtonLabel(),
      icon: "weblink",
      size: Size.sm,
      callback: async () => {
        if (!node.url) return;
        navigation.openLink(node.url);
      }
    } as IButtonParams
  ]);
</script>

{#if look === "boxed"}
  <div
    class="flex w-full h-10 border-b border-brs2 divide-x divide-brs2"
  >
    {#each buttons as button (button.label)}
      <button
        type="button"
        class="flex flex-1 min-w-0 items-center justify-center gap-1.5 text-b2 text-fgs2 hover:text-fgs1 hover:bg-bgs2-striped"
        onclick={(e) => button.callback?.(e)}
      >
        <Icon icon={button.icon ?? ""} size={Size.sm} />
        <span class="truncate">{button.label}</span>
      </button>
    {/each}
  </div>
{:else if look === "soft"}
  <div class="grid grid-cols-[repeat(auto-fit,minmax(0,1fr))] gap-2 w-full">
    {#each buttons as button (button.label)}
      <button
        type="button"
        class={cn(
          "flex items-center justify-center gap-1.5 h-9 px-3 min-w-0 text-b2 bg-bgs3 text-fgs1 hover:bg-bgs3-striped",
          $shape.isRounded ? "rounded-full" : "rounded-md"
        )}
        onclick={(e) => button.callback?.(e)}
      >
        <Icon icon={button.icon ?? ""} size={Size.sm} />
        <span class="truncate">{button.label}</span>
      </button>
    {/each}
  </div>
{:else if look === "primary"}
  {@const open = buttons[buttons.length - 1]}
  {@const others = buttons.slice(0, -1)}
  <div class="flex items-center gap-2 w-full">
    <button
      type="button"
      class={cn(
        "flex flex-1 min-w-0 items-center justify-center gap-1.5 h-9 px-4 text-b2 bg-fgs1 text-bgs1 hover:opacity-90",
        $shape.isRounded ? "rounded-full" : "rounded-md"
      )}
      onclick={(e) => open.callback?.(e)}
    >
      <span class="truncate">{open.label}</span>
      <Icon icon="ph:arrow-up-right" size={Size.xs} class="stroke-bgs1 text-bgs1" />
    </button>
    {#each others as button (button.label)}
      <button
        type="button"
        aria-label={button.label}
        title={button.label}
        class={cn(
          "flex items-center justify-center w-9 h-9 shrink-0 border border-brs2 text-fgs2 hover:text-fgs1 hover:bg-bgs2-striped",
          $shape.isRounded ? "rounded-full" : "rounded-md"
        )}
        onclick={(e) => button.callback?.(e)}
      >
        <Icon icon={button.icon ?? ""} size={Size.sm} />
      </button>
    {/each}
  </div>
{:else if look === "chips"}
  <div class="flex flex-wrap items-center gap-1 w-full -ml-2">
    {#each buttons as button (button.label)}
      <button
        type="button"
        class={cn(
          "flex items-center gap-1.5 h-8 px-2 text-b3 text-fgs2 hover:text-fgs1 hover:bg-bgs3-striped",
          $shape.isRounded ? "rounded-full" : "rounded-md"
        )}
        onclick={(e) => button.callback?.(e)}
      >
        <Icon icon={button.icon ?? ""} size={Size.xs} />
        {button.label}
      </button>
    {/each}
  </div>
{:else}
  <ButtonGroup size={Size.xs} {buttons} isFooter={true} />
{/if}
