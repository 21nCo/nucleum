<svelte:options runes={true} />

<script lang="ts">
  import { page } from "$app/stores";
  import FullScreenOverlay from "@21n/ui/elements/modal/FullScreenOverlay.svelte";
  import { requireActionRenderer } from "@nucleum/shared-state/resources/action-renderer";
  import { resolveFullScreenOverlayPath } from "@nucleum/shell/overlays/full-screen-overlay";

  const ComponentResolver = requireActionRenderer();

  const path = $derived(resolveFullScreenOverlayPath($page.url.searchParams));
</script>

{#if path}
  <FullScreenOverlay
    class="bg-bgs1"
    data-testid="overlay-layer"
    data-overlay={path}
    data-full-screen="true"
  >
    {#key path}
      <ComponentResolver {path} params={{ isInline: false }} />
    {/key}
  </FullScreenOverlay>
{/if}
