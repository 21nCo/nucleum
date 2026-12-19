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
   * How an X profile or YouTube channel page draws the account, in the
   * direction of the Kindle book banner:
   * - banner: a header band with the avatar, name, handle, bio and counts,
   *   and the saved posts or videos listed below;
   * - centered: a large centred avatar with the name, handle and counts, and
   *   the saved items as a grid of cards;
   * - feed: a compact header with the avatar on the right, then the saved
   *   items as a feed of post cards.
   */
  type ProfileLookName = "banner" | "centered" | "feed";

  let {
    node,
    clips = undefined,
    look
  }: {
    node: any;
    /** Saved posts or videos, passed apart from `node` as the store fills them in later. */
    clips?: any[] | undefined;
    look: ProfileLookName;
  } = $props();

  const isChannel = $derived(node.contentType === NodeType.YOUTUBE_CHANNEL);
  const platform = $derived(isChannel ? "YouTube channel" : "X profile");
  const name = $derived<string>(
    node.body?.name || node.metadata?.authorName || node.label || "Profile"
  );
  const handle = $derived.by(() => {
    if (node.body?.username) return `@${node.body.username}`;
    const match = String(node.url ?? "").match(/\/@?([^/?#]+)\/?$/);
    return match ? `@${match[1].replace(/^@/, "")}` : "";
  });
  const avatar = $derived<string | undefined>(
    node.body?.profileImageUrl
      ? String(node.body.profileImageUrl).replace("_x96.", "_400x400.")
      : undefined
  );
  const bio = $derived<string>(node.body?.bio || node.body?.description || "");
  const items = $derived<any[]>(Array.isArray(clips) ? clips : []);
  const countLabel = $derived(
    items.length
      ? `${items.length} saved ${isChannel ? "video" : "post"}${items.length === 1 ? "" : "s"}`
      : ""
  );
  const openLabel = $derived(isChannel ? "Open on YouTube" : "Open on X");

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
      tooltip={node.url}
      onclick={openAccount}
    />
  {/if}
{/snippet}

{#snippet emptyItems()}
  <p class="text-b2 text-fgs3">
    No saved {isChannel ? "videos" : "posts"} from this {isChannel ? "channel" : "profile"} yet.
  </p>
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

{#if look === "banner"}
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
        <div class="flex pt-1 -ml-2">{@render openButton()}</div>
      </div>
    </header>
    <section class="flex flex-col gap-1 px-8 py-6">
      <h3 class="text-h5 font-medium text-fgs1 px-2 pb-2">
        Saved {isChannel ? "videos" : "posts"}
      </h3>
      {#each items as item (item.id)}
        {@render itemRow(item)}
      {:else}
        <div class="px-2">{@render emptyItems()}</div>
      {/each}
    </section>
  </div>
{:else if look === "centered"}
  <div class="flex flex-col w-full h-full overflow-y-auto items-center gap-8 px-10 py-10">
    <div class="flex flex-col items-center gap-2 text-center max-w-xl">
      {@render avatarMark("w-28 h-28")}
      <h2 class="text-h2 font-medium text-fgs1 pt-2">{name}</h2>
      <span class="text-b2 text-fgs3">{[handle, platform].filter(Boolean).join(" · ")}</span>
      {#if bio}<p class="text-b2 text-fgs2">{bio}</p>{/if}
      {#if countLabel}<span class="text-b3 text-fgs3">{countLabel}</span>{/if}
      {@render openButton()}
    </div>
    {#if items.length}
      <div class="grid grid-cols-2 gap-4 w-full max-w-3xl">
        {#each items as item (item.id)}
          <article
            class={cn(
              "flex flex-col gap-3 p-4 border border-brs2 bg-bgs1 shadow-sm",
              $shape.isRounded ? "rounded-2xl" : "rounded-lg"
            )}
          >
            <p class="text-b2 text-fgs1 line-clamp-5">{itemText(item)}</p>
            <div class="flex items-center justify-between gap-2 mt-auto">
              <span class="text-b3 text-fgs3">{itemDate(item)}</span>
              <Button
                icon="ph:arrow-up-right"
                style={ButtonStyle.GHOST}
                size={Size.sm}
                isSquare={true}
                tooltip="Open"
                ariaLabel="Open"
                onclick={(event) => openItem(event, item)}
              />
            </div>
          </article>
        {/each}
      </div>
    {:else}
      {@render emptyItems()}
    {/if}
  </div>
{:else}
  <div class="flex flex-col w-full h-full overflow-y-auto gap-6 px-10 py-8 max-w-3xl mx-auto">
    <header class="flex items-start justify-between gap-6 shrink-0">
      <div class="flex flex-col gap-1 min-w-0">
        <h2 class="text-h3 font-medium text-fgs1 truncate">{name}</h2>
        <span class="text-b2 text-fgs3">{[handle, platform].filter(Boolean).join(" · ")}</span>
        {#if bio}<p class="text-b2 text-fgs2 pt-1">{bio}</p>{/if}
        <div class="flex items-center gap-3 pt-1 -ml-2">
          {@render openButton()}
          {#if countLabel}<span class="text-b3 text-fgs3">{countLabel}</span>{/if}
        </div>
      </div>
      {@render avatarMark("w-16 h-16")}
    </header>
    <div class="flex flex-col gap-3">
      {#each items as item (item.id)}
        <article
          class={cn(
            "flex gap-3 p-4 border border-brs2 bg-bgs1",
            $shape.isRounded ? "rounded-2xl" : "rounded-lg"
          )}
        >
          {@render avatarMark("w-9 h-9")}
          <div class="flex flex-col gap-1 min-w-0 flex-1">
            <span class="text-b3 text-fgs3">
              {[name, itemDate(item)].filter(Boolean).join(" · ")}
            </span>
            <p class="text-b2 text-fgs1">{itemText(item)}</p>
          </div>
          <Button
            icon="ph:arrow-up-right"
            style={ButtonStyle.GHOST}
            size={Size.sm}
            isSquare={true}
            tooltip="Open"
            ariaLabel="Open"
            onclick={(event) => openItem(event, item)}
          />
        </article>
      {:else}
        {@render emptyItems()}
      {/each}
    </div>
  </div>
{/if}
