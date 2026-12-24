<script lang="ts">
  import BannerPage, {
    type BannerItem
  } from "@21n/ui/compositions/banner/BannerPage.svelte";
  import { formatShortDate } from "@21n/shared-utils/datetime/date-formatting";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import ImagePreview from "@nucleum/features/memory/node/content/ImagePreview.svelte";
  import OpenLinkButton from "@nucleum/features/memory/node/content/web/OpenLinkButton.svelte";
  import type { SavedItemsLookProps } from "@nucleum/features/memory/node/content/web/saved-items-look";

  /**
   * A social profile or YouTube channel page: a banner with the avatar, name,
   * handle, platform, bio and saved count, and the saved posts, videos or
   * repositories listed below.
   */
  let { node, clips = undefined }: SavedItemsLookProps = $props();

  /** Each profile type's platform name, the place its link opens, and what it saves. */
  const PLATFORMS: Partial<Record<string, { name: string; site: string; items: string }>> = {
    [NodeType.TWITTER_PROFILE]: { name: "X profile", site: "X", items: "posts" },
    [NodeType.YOUTUBE_CHANNEL]: { name: "YouTube channel", site: "YouTube", items: "videos" },
    [NodeType.INSTAGRAM_PROFILE]: { name: "Instagram profile", site: "Instagram", items: "posts" },
    [NodeType.FACEBOOK_PROFILE]: { name: "Facebook page", site: "Facebook", items: "posts" },
    [NodeType.LINKEDIN_PROFILE]: { name: "LinkedIn profile", site: "LinkedIn", items: "posts" },
    [NodeType.GITHUB_PROFILE]: { name: "GitHub profile", site: "GitHub", items: "repositories" },
    [NodeType.BLUESKY_PROFILE]: { name: "Bluesky profile", site: "Bluesky", items: "posts" },
    [NodeType.THREADS_PROFILE]: { name: "Threads profile", site: "Threads", items: "posts" },
    [NodeType.MASTODON_PROFILE]: { name: "Mastodon profile", site: "Mastodon", items: "posts" },
    [NodeType.REDDIT_PROFILE]: { name: "Reddit profile", site: "Reddit", items: "posts" }
  };

  const info = $derived(
    PLATFORMS[node.contentType] ?? { name: "Profile", site: "the web", items: "posts" }
  );
  /** The note's own label first, so a renamed profile shows its new name. */
  const name = $derived<string>(
    node.label ||
      node.body?.name ||
      node.body?.displayName ||
      node.metadata?.authorName ||
      "Profile"
  );
  const handle = $derived.by(() => {
    if (node.body?.username) return `@${node.body.username}`;
    let segments: string[] = [];
    try {
      segments = new URL(String(node.url ?? "")).pathname.split("/").filter(Boolean);
    } catch {
      return "";
    }
    /**
     * A YouTube channel's @handle comes before tabs such as /videos; a
     * channel linked by its id has no handle to show.
     */
    const atSegment = segments.find((segment) => segment.startsWith("@"));
    const name =
      atSegment ??
      (node.contentType === NodeType.YOUTUBE_CHANNEL ? undefined : segments.at(-1));
    return name ? `@${name.replace(/^@/, "")}` : "";
  });
  const avatar = $derived<string | undefined>(
    node.body?.profileImageUrl || node.body?.avatarUrl || node.metadata?.thumbnailUrl
      ? String(
          node.body?.profileImageUrl || node.body?.avatarUrl || node.metadata?.thumbnailUrl
        ).replace("_x96.", "_400x400.")
      : undefined
  );
  const items = $derived<BannerItem[]>(
    (Array.isArray(clips) ? clips : []).map((item) => ({
      id: item?.id ? String(item.id) : "",
      text: item?.text || item?.body?.content || item?.body?.text || item?.label || "",
      sub: formatShortDate(item?.body?.postedAt || item?.createdAt)
    }))
  );
  const countLabel = $derived(
    items.length
      ? `${items.length} saved ${items.length === 1 ? info.items.replace(/ies$/, "y").replace(/s$/, "") : info.items}`
      : ""
  );
</script>

{#snippet avatarMark()}
  {#if avatar}
    <span
      class="relative flex w-24 h-24 shrink-0 overflow-hidden rounded-full border border-brs2 bg-bgs3"
    >
      <ImagePreview src={avatar} class="w-full h-full object-cover" />
    </span>
  {:else}
    <span
      class="flex items-center justify-center w-24 h-24 rounded-full shrink-0 bg-bgs3 text-h3 font-medium text-fgs2"
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  {/if}
{/snippet}

{#snippet openButton()}
  <OpenLinkButton url={node.url} label={`Open on ${info.site}`} />
{/snippet}

<BannerPage
  eyebrow={info.name}
  title={name}
  subtitle={handle}
  description={node.body?.bio || node.body?.description || ""}
  meta={countLabel}
  listHeading={`Saved ${info.items}`}
  {items}
  emptyText={`No saved ${info.items} from this ${info.name.toLowerCase()} yet.`}
  media={avatarMark}
  action={openButton}
  onOpenItem={(event, item) => navigation.resourceClickHandler(event, item.id)}
/>
