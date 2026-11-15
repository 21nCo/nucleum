<svelte:options runes={true} />

<script lang="ts">
  import { cn } from "@21n/ui/environment/presentation";

  let {
    shape = "document",
    testId = "resource-page-loading"
  }: {
    /**
     * The layout of the page that is loading, so the skeleton has its shape:
     * `document` for a note or page, `columns` for a list beside a main area
     * (an objective), `list` for a title over rows (a collection) and
     * `sidenav` for a side nav beside content (a space).
     */
    shape?: "document" | "columns" | "list" | "sidenav";
    testId?: string;
  } = $props();
</script>

{#snippet bar(className: string)}
  <div class={cn("rounded-md bg-bgs3", className)}></div>
{/snippet}

{#snippet lines()}
  <div class="flex flex-col gap-3">
    {@render bar("h-2 w-3/4")}
    {@render bar("h-2 w-1/2")}
    {@render bar("h-2 w-2/3")}
  </div>
{/snippet}

{#snippet rows(count: number)}
  <div class="flex flex-col gap-4">
    {#each Array.from({ length: count }) as _, index (index)}
      <div class="flex items-center gap-3">
        {@render bar("h-5 w-5 shrink-0")}
        {@render bar(index % 2 ? "h-2 w-1/2" : "h-2 w-2/3")}
      </div>
    {/each}
  </div>
{/snippet}

<div
  class="animate-pulse flex w-full h-full motion-reduce:animate-none"
  data-testid={testId}
  aria-busy="true"
  aria-label="Loading"
>
  {#if shape === "document"}
    <div class="flex flex-col gap-8 w-full max-w-[50rem] mx-auto px-6 pt-12">
      <div class="flex items-center gap-3">
        {@render bar("h-8 w-8")}
        {@render bar("h-4 w-60")}
      </div>
      {@render lines()}
    </div>
  {:else if shape === "columns"}
    <div class="flex flex-col gap-6 w-80 shrink-0 p-6 border-r border-brs3">
      {@render bar("h-4 w-40")}
      {@render rows(4)}
    </div>
    <div class="flex flex-col gap-8 flex-1 min-w-0 p-6">
      {@render bar("h-4 w-48")}
      {@render lines()}
    </div>
  {:else if shape === "list"}
    <div class="flex flex-col gap-8 w-full p-6">
      <div class="flex items-center gap-3">
        {@render bar("h-8 w-8")}
        {@render bar("h-4 w-60")}
      </div>
      {@render rows(5)}
    </div>
  {:else}
    <div class="flex flex-col gap-6 w-80 shrink-0 p-4 border-r border-brs3">
      {@render rows(6)}
    </div>
    <div class="flex-1 min-w-0"></div>
  {/if}
</div>
