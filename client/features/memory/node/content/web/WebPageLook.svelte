<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import { isValidString } from "@21n/shared-utils/text.utils";
  import { resolveHostname } from "@21n/shared-utils/url.utils";
  import FileView from "@21n/ui/compositions/files/FileView.svelte";
  import StageFrame from "@21n/ui/compositions/media/StageFrame.svelte";
  import OpenLinkButton from "@nucleum/features/memory/node/content/web/OpenLinkButton.svelte";
  import ImagePreview from "@nucleum/features/memory/node/content/ImagePreview.svelte";
  import type { IWebPage } from "@nucleum/features/memory/node/node.type";
  import { resolveUrlData } from "@nucleum/features/memory/node/url.utils";

  /**
   * A web page's page: the page's image fills a rounded stage, with its
   * title, description and domain over a dark fade at the bottom and a
   * Visit button.
   */
  let {
    node,
    isTopRightCovered = false
  }: {
    node: IWebPage;
    /** Something sits over the page's top-right corner; the preview's close button moves below it. */
    isTopRightCovered?: boolean;
  } = $props();

  const metadata = $derived((node.metadata ?? {}) as Record<string, any>);
  const image = $derived<string | undefined>(
    isValidString(metadata.ogImage) ? metadata.ogImage : undefined
  );
  const screenshot = $derived(metadata.screenshotFile);
  const title = $derived<string>(metadata.ogTitle || node.label || node.url);
  const description = $derived<string>(
    metadata.ogDescription || (node.body as { description?: string } | undefined)?.description || ""
  );
  const domain = $derived(resolveHostname(node.url) ?? node.url ?? "");
  /** The site's name from its domain, such as wikipedia for en.wikipedia.org. */
  const siteName = $derived(domain.split(".").slice(-2)[0] ?? domain);
  const favicon = $derived<string | undefined>(
    metadata.favicon || metadata.faviconLink || undefined
  );

  /**
   * Pages known to load in a frame offer a live preview, as before. Only
   * providers on that list load, in a sandbox that keeps the page from
   * navigating the app; it keeps the provider's own origin so its embeds can
   * sign in and store settings.
   */
  const isLivePreviewable = $derived(
    !!node.url &&
      !!resolveUrlData(node.url)?.isIframeable &&
      !isAppOrigin(node.url)
  );

  /** Whether a link is on the app's own origin, which never loads in the preview. */
  function isAppOrigin(url: string) {
    try {
      return new URL(url).origin === window.location.origin;
    } catch {
      return true;
    }
  }
  let isLive = $state(false);
</script>

{#snippet visual(className: string)}
  {#if image}
    <ImagePreview src={image} class={cn(className, "object-cover")} />
  {:else if screenshot}
    <FileView id={screenshot} class={cn(className, "object-cover object-top")} />
  {:else}
      <div
        class={cn(
          className,
          "flex items-center justify-center bg-gradient-to-br from-bgs2 to-bgs3"
        )}
      >
        <span class="text-h1 font-medium text-fgs3 lowercase">
          {siteName}
        </span>
      </div>
  {/if}
{/snippet}

{#snippet siteRow(isOnDark: boolean)}
  <span
    class={cn("flex items-center gap-2 min-w-0 text-b3", {
      "text-fgs3": !isOnDark,
      "text-bgs4": isOnDark
    })}
  >
    {#if favicon}
      <ImagePreview src={favicon} class="w-4 h-4 rounded-sm shrink-0" />
    {:else}
        <Icon icon="link" size={Size.xs} class={isOnDark ? "stroke-bgs4" : ""} />
    {/if}
    <span class="truncate">{domain}</span>
  </span>
{/snippet}

{#snippet livePreviewButton()}
  {#if isLivePreviewable}
    <Button
      label="Live preview"
      icon="play"
      size={Size.sm}
      isPreventMinWidth={true}
      isBoxed={!$shape.isFramed}
      class={$shape.isFramed ? "" : "px-6"}
      tooltip="Load the page here"
      onclick={() => (isLive = true)}
    />
  {/if}
{/snippet}

<StageFrame class="relative flex flex-1 min-w-0 overflow-hidden bg-bgs3">
  {#if isLive && isLivePreviewable}
    <iframe
      src={node.url}
      title="Live preview of {title}"
      class="absolute inset-0 w-full h-full border-0 bg-bgs1"
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation"
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
      allowfullscreen
    ></iframe>
    <div class={cn("absolute right-3", isTopRightCovered ? "top-14" : "top-3")}>
      <Button
        icon="cross"
        label="Close preview"
        size={Size.sm}
        isPreventMinWidth={true}
        onclick={() => (isLive = false)}
      />
    </div>
  {:else}
  {@render visual("absolute inset-0 w-full h-full")}
  <div
    class="absolute inset-x-0 bottom-0 h-3/5 bg-gradient-to-t from-fgs1 to-transparent opacity-90"
  ></div>
  <div
    class={cn("absolute inset-x-0 bottom-0 flex items-end justify-between gap-4 pl-8 pt-24", {
      "pr-8 pb-7": $shape.isFramed,
      "pb-0 pr-0": !$shape.isFramed
    })}
  >
    <div class={cn("flex flex-col gap-2 min-w-0", { "pb-7": !$shape.isFramed })}>
      {@render siteRow(true)}
      <h2 class="text-h2 leading-tight font-medium text-bgs1 line-clamp-2">
        {title}
      </h2>
      {#if description}
        <p class="text-b2 text-bgs4 line-clamp-2 max-w-2xl">{description}</p>
      {/if}
    </div>
    <div class={cn("flex shrink-0 gap-2", { "h-12 gap-0": !$shape.isFramed })}>
      {@render livePreviewButton()}
      <OpenLinkButton
        url={node.url}
        label="Visit"
        style={ButtonStyle.DEFAULT}
        isPreventMinWidth={true}
        isShownWithoutUrl={true}
        class={$shape.isFramed ? "" : "px-6"}
      />
    </div>
  </div>
  {/if}
</StageFrame>
