<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import { isValidString } from "@21n/shared-utils/text.utils";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import FileView from "@21n/ui/compositions/files/FileView.svelte";
  import ImagePreview from "@nucleum/features/memory/node/content/ImagePreview.svelte";
  import type { IWebPage } from "@nucleum/features/memory/node/node.type";

  /**
   * How a web page's page draws the page it saved:
   * - card: a link preview card with the page's image, title, description
   *   and domain, and a Visit button;
   * - cover: the page's image filling a rounded stage, with its title and
   *   domain over a dark fade at the bottom;
   * - split: the image on one side and the title, description, domain and
   *   Visit button on the other.
   */
  type WebPageLookName = "card" | "cover" | "split";

  let { node, look }: { node: IWebPage; look: WebPageLookName } = $props();

  const metadata = $derived((node.metadata ?? {}) as Record<string, any>);
  const image = $derived<string | undefined>(
    isValidString(metadata.ogImage) ? metadata.ogImage : undefined
  );
  const screenshot = $derived(metadata.screenshotFile);
  const title = $derived<string>(metadata.ogTitle || node.label || node.url);
  const description = $derived<string>(metadata.ogDescription ?? "");
  const domain = $derived.by(() => {
    try {
      return new URL(node.url).hostname.replace(/^www\./, "");
    } catch {
      return node.url ?? "";
    }
  });
  const favicon = $derived<string | undefined>(
    metadata.favicon || metadata.faviconLink || undefined
  );

  function visit() {
    if (node.url) navigation.openLink(node.url);
  }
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
      <span class="text-[2.5rem] font-medium text-fgs3 lowercase">
        {domain.split(".")[0]}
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

{#snippet visitButton(isOnDark: boolean)}
  <button
    type="button"
    class={cn(
      "flex items-center gap-1 h-8 px-4 shrink-0 text-b3",
      $shape.isRounded ? "rounded-full" : "rounded-md",
      isOnDark ? "bg-bgs1 text-fgs1 hover:opacity-90" : "bg-fgs1 text-bgs1 hover:opacity-90"
    )}
    onclick={visit}
  >
    Visit
    <Icon
      icon="ph:arrow-up-right"
      size={Size.xs}
      class={isOnDark ? "stroke-fgs1 text-fgs1" : "stroke-bgs1 text-bgs1"}
    />
  </button>
{/snippet}

{#if look === "card"}
  <article
    class={cn(
      "flex flex-col w-full max-w-xl mx-8 overflow-hidden bg-bgs1 border border-brs2 shadow-md",
      $shape.isRounded ? "rounded-3xl" : "rounded-xl"
    )}
  >
    {@render visual("w-full aspect-[1.91/1]")}
    <div class="flex flex-col gap-2 p-5">
      <h2 class="text-b1 font-medium text-fgs1 line-clamp-2">{title}</h2>
      {#if description}
        <p class="text-b2 text-fgs2 line-clamp-3">{description}</p>
      {/if}
      <div class="flex items-center justify-between gap-3 pt-2">
        {@render siteRow(false)}
        {@render visitButton(false)}
      </div>
    </div>
  </article>
{:else if look === "cover"}
  <div class="flex w-full h-full p-4">
    <div
      class={cn(
        "relative flex flex-1 min-w-0 overflow-hidden bg-bgs3",
        $shape.isRounded ? "rounded-3xl" : "rounded-xl"
      )}
    >
      {@render visual("absolute inset-0 w-full h-full")}
      <div
        class="absolute inset-x-0 bottom-0 h-3/5 bg-gradient-to-t from-fgs1 to-transparent opacity-90"
      ></div>
      <div
        class="absolute inset-x-0 bottom-0 flex items-end justify-between gap-4 px-8 pt-24 pb-7"
      >
        <div class="flex flex-col gap-2 min-w-0">
          {@render siteRow(true)}
          <h2 class="text-[1.625rem] leading-tight font-medium text-bgs1 line-clamp-2">
            {title}
          </h2>
          {#if description}
            <p class="text-b2 text-bgs4 line-clamp-2 max-w-2xl">{description}</p>
          {/if}
        </div>
        {@render visitButton(true)}
      </div>
    </div>
  </div>
{:else}
  <div class="flex items-center gap-10 w-full max-w-5xl px-10">
    <div
      class={cn(
        "flex-1 min-w-0 overflow-hidden border border-brs2 shadow-sm",
        $shape.isRounded ? "rounded-2xl" : "rounded-lg"
      )}
    >
      {@render visual("w-full aspect-[4/3]")}
    </div>
    <div class="flex flex-col gap-4 w-80 shrink-0">
      {@render siteRow(false)}
      <h2 class="text-[1.5rem] leading-tight font-medium text-fgs1 line-clamp-3">
        {title}
      </h2>
      {#if description}
        <p class="text-b2 text-fgs2 line-clamp-5">{description}</p>
      {/if}
      <div class="flex pt-2">{@render visitButton(false)}</div>
    </div>
  </div>
{/if}
