<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import { socialSubNodeTypeList } from "@nucleum/features/memory/node/node.type";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import type { INode } from "@nucleum/features/memory/node/node.type";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";

  let { node }: { node: INode } = $props();

  let platformDisplay = $derived(
    socialSubNodeTypeList.has(node.contentType)
      ? resolvePlatformInfo(node.contentType)
      : "Social"
  );

  function resolvePlatformInfo(contentType: NodeType) {
    const platformMap: Partial<Record<NodeType, string>> = {
      [NodeType.LINKEDIN_GROUP]: "LinkedIn Group",
      [NodeType.FACEBOOK_GROUP]: "Facebook Group",
      [NodeType.REDDIT_SUB]: "Subreddit"
    };

    return platformMap[contentType] || "Social";
  }

  /**
   * The group's handle as its link shows it: r/name for a subreddit, the
   * name after /groups/ for a Facebook group. Undefined when the link holds
   * no readable name, such as a LinkedIn group's number.
   */
  function resolveHandle(): string | undefined {
    if (!node.url) return undefined;
    try {
      const segments = new URL(node.url).pathname
        .split("/")
        .filter((segment) => segment.length > 0);
      if (segments[0] === "r" && segments[1]) return `r/${segments[1]}`;
      if (segments[0] === "groups" && segments[1] && !/^\d+$/.test(segments[1])) {
        return segments[1];
      }
    } catch (error) {
      console.warn("Failed to parse group URL:", node.url, error);
    }
    return undefined;
  }

  const handle = $derived(resolveHandle());

  function getDisplayName() {
    return (
      node.label ||
      node.body?.name ||
      node.body?.displayName ||
      node.metadata?.displayName ||
      handle ||
      platformDisplay
    );
  }

  function getBio() {
    return node.body?.bio || "";
  }
</script>

<div class="flex justify-center items-center h-full w-full">
  <div
    class="flex flex-col items-center gap-5 p-8 border border-brs2 bg-bgs1 rounded-md app-rounded:rounded-2xl max-w-md"
  >
    <div class="flex flex-col gap-1 text-center">
      <div class="text-h4 font-semibold text-fgs1">{getDisplayName()}</div>
      {#if handle}<div class="text-b3 text-fgs3">{handle}</div>{/if}
      <div class="text-b4 text-fgs2">{platformDisplay}</div>
    </div>

    {#if getBio()}
      <div class="text-center text-b3 text-fgs2 max-w-xs">{getBio()}</div>
    {/if}

    {#if node.url}
      <Button
        label={`Open ${platformDisplay}`}
        icon="ph:arrow-up-right"
        style={ButtonStyle.GHOST}
        variant={ButtonVariant.PRIMARY}
        size={Size.sm}
        tooltip={node.url}
        onclick={() => node.url && navigation.openLink(node.url)}
      />
    {/if}
  </div>
</div>
