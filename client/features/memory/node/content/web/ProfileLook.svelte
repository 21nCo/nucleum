<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import ImagePreview from "@nucleum/features/memory/node/content/ImagePreview.svelte";

  /**
   * A social profile or YouTube channel page: a header band with the avatar,
   * name, handle, platform, bio and saved count, and the saved posts, videos
   * or repositories listed below. The boxed style draws the band edge to edge
   * with a boxed Open cell.
   */
  let {
    node,
    clips = undefined
  }: {
    node: any;
    /** Saved items, passed apart from `node` as the store fills them in later. */
    clips?: any[] | undefined;
  } = $props();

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
  const platform = $derived(info.name);
  const name = $derived<string>(
    node.body?.name || node.metadata?.authorName || node.label || "Profile"
  );
  const handle = $derived.by(() => {
    if (node.body?.username) return `@${node.body.username}`;
    const match = String(node.url ?? "").match(/\/@?([^/?#]+)\/?$/);
    return match ? `@${match[1].replace(/^@/, "")}` : "";
  });
  const avatar = $derived<string | undefined>(
    node.body?.profileImageUrl || node.body?.avatarUrl || node.metadata?.thumbnailUrl
      ? String(
          node.body?.profileImageUrl || node.body?.avatarUrl || node.metadata?.thumbnailUrl
        ).replace("_x96.", "_400x400.")
      : undefined
  );
  const bio = $derived<string>(node.body?.bio || node.body?.description || "");
  const items = $derived<any[]>(Array.isArray(clips) ? clips : []);
  const countLabel = $derived(
    items.length
      ? `${items.length} saved ${items.length === 1 ? info.items.replace(/ies$/, "y").replace(/s$/, "") : info.items}`
      : ""
  );
  const openLabel = $derived(`Open on ${info.site}`);

  function itemText(item: any) {
    return (
      item?.text ||
      item?.body?.content ||
      item?.body?.text ||
      item?.label ||
      ""
    );
  }

  function itemDate(item: any) {
    const raw = item?.body?.postedAt || item?.createdAt;
    if (!raw) return "";
    const date = new Date(raw);
    return isNaN(date.getTime())
      ? ""
      : date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }

  function openItem(event: MouseEvent, item: any) {
    if (item?.id) navigation.resourceClickHandler(event, item.id);
  }

  function openAccount() {
    if (node.url) navigation.openLink(node.url);
  }
</script>

{#snippet avatarMark(sizeClass: string)}
  {#if avatar}
    <span
      class={cn(sizeClass, "relative flex shrink-0 overflow-hidden rounded-full border border-brs2 bg-bgs3")}
    >
      <ImagePreview src={avatar} class="w-full h-full object-cover" />
    </span>
  {:else}
    <span
      class={cn(
        sizeClass,
        "flex items-center justify-center rounded-full shrink-0 bg-bgs3 text-h3 font-medium text-fgs2"
      )}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  {/if}
{/snippet}

{#snippet openButton()}
  {#if node.url}
    <Button
      label={openLabel}
      icon="ph:arrow-up-right"
      style={ButtonStyle.GHOST}
      variant={ButtonVariant.PRIMARY}
      size={Size.sm}
      isBoxed={!$shape.isFramed}
      tooltip={node.url}
      onclick={openAccount}
    />
  {/if}
{/snippet}

{#snippet emptyItems()}
  <p class="text-b2 text-fgs3">No saved {info.items} from this {platform.toLowerCase()} yet.</p>
{/snippet}

{#snippet itemRow(item: any)}
  <Button
    style={ButtonStyle.GHOST}
    isExpandToFullWidth={true}
    class="!h-auto !justify-start py-3 text-left"
    onclick={(event) => openItem(event, item)}
  >
    <span class="flex flex-col gap-1 min-w-0">
      <span class="text-b2 text-fgs1 line-clamp-3">{itemText(item)}</span>
      {#if itemDate(item)}<span class="text-b3 text-fgs3">{itemDate(item)}</span>{/if}
    </span>
  </Button>
{/snippet}

  <div class="flex flex-col w-full h-full overflow-y-auto">
    <header
      class={cn("flex items-center gap-6 px-10 pt-10 pb-8 bg-bgs2 shrink-0", {
        "m-4 mb-0": $shape.isFramed,
        "border-b border-brs2": !$shape.isFramed,
        "rounded-3xl": $shape.isRounded,
        "rounded-xl": $shape.isFramed && !$shape.isRounded
      })}
    >
      {@render avatarMark("w-24 h-24")}
      <div class="flex flex-col gap-2 min-w-0">
        <span class="text-b3 text-fgs3">{platform}</span>
        <h2 class="text-h1 font-medium text-fgs1 truncate">{name}</h2>
        {#if handle}<span class="text-base text-fgs2">{handle}</span>{/if}
        {#if bio}<p class="text-b2 text-fgs2 line-clamp-2 max-w-2xl">{bio}</p>{/if}
        {#if countLabel}<span class="text-b3 text-fgs3">{countLabel}</span>{/if}
        <div class={cn("flex", $shape.isFramed ? "pt-1 -ml-2" : "mt-1 h-10 border border-brs2 w-fit")}>
          {@render openButton()}
        </div>
      </div>
    </header>
    <section class="flex flex-col gap-1 px-8 py-6">
      <h3 class="text-h5 font-medium text-fgs1 px-2 pb-2">Saved {info.items}</h3>
      {#each items as item (item.id)}
        {@render itemRow(item)}
      {:else}
        <div class="px-2">{@render emptyItems()}</div>
      {/each}
    </section>
  </div>

