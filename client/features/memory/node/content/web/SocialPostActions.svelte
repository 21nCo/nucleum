<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import {
    ButtonStyle,
    ButtonVariant,
    type IButtonParams
  } from "@21n/ui/elements/button/button.type";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { Size } from "@21n/ui/elements/size.enum";

  import { type INode } from "@nucleum/features/memory/node/node.type";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import { resolveCopyablePostText } from "@nucleum/features/memory/node/content/web/social/social-widgets";
  import { properCase } from "@21n/shared-utils/text.utils";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";

  /**
   * How the actions row draws:
   * - boxed: the boxed style's row, full width under the panel tabs, cells
   *   split by dividers;
   * - primary: the framed styles' row, the open action as a filled button
   *   with copy as an icon beside it.
   */
  type ActionsLook = "boxed" | "primary";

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
  <div class="flex w-full h-10 border-b border-brs2 divide-x divide-brs2">
    {#each buttons as button, index (button.label)}
      <Button
        label={button.label}
        icon={button.icon}
        style={ButtonStyle.GHOST}
        variant={index === buttons.length - 1
          ? ButtonVariant.PRIMARY
          : ButtonVariant.SECONDARY}
        isBoxed={true}
        isExpandToFullWidth={true}
        class="flex-1 min-w-0"
        onclick={(e) => button.callback?.(e)}
      />
    {/each}
  </div>
{:else if look === "primary"}
  {@const open = buttons[buttons.length - 1]}
  {@const others = buttons.slice(0, -1)}
  <div class="flex items-center gap-2 w-full">
    <Button
      label={open.label}
      icon={open.icon}
      variant={ButtonVariant.PRIMARY}
      size={Size.sm}
      isExpandToFullWidth={true}
      isPreventMinWidth={true}
      class="flex-1 min-w-0"
      onclick={(e) => open.callback?.(e)}
    />
    {#each others as button (button.label)}
      <Button
        icon={button.icon}
        style={ButtonStyle.OUTLINED}
        size={Size.sm}
        isSquare={true}
        tooltip={button.label}
        ariaLabel={button.label}
        onclick={(e) => button.callback?.(e)}
      />
    {/each}
  </div>
{/if}
