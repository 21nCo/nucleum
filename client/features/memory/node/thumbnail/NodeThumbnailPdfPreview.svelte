<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { hideOnOverlay } from "@nucleum/features/memory/node/thumbnail/pdf-overlay.action";
  import context from "@nucleum/client/runtime/context.store";

  let { url = "" }: { url?: string } = $props();
</script>

<UnstyledButton
  class="pdf-thumbnail userdata absolute inset-0 w-full h-full overflow-clip rounded-t-md"
>
  <iframe
    use:hideOnOverlay={{
      enabled: $context.isEmbed
    }}
    src={url + "#toolbar=0&navpanes=0&scrollbar=0&page=1"}
    width="100%"
    height="100%"
    class="shadow-md overflow-clip rounded-t-md"
    title="PDF Preview"
    allowfullscreen
  ></iframe>
  <div
    class="absolute inset-0 w-full h-full bg-linear-to-b/srgb from-transparent via-bgs1/5 to-bgs1"
  ></div>
</UnstyledButton>

<style>
  :global(button.pdf-thumbnail) {
    aspect-ratio: 3/4;
    max-width: 100%;
    max-height: 100%;
  }
  @media not all and (min-resolution: 0.001dpcm) {
    @supports (-webkit-appearance: none) {
      :global(button.pdf-thumbnail) {
        -webkit-user-select: none;
        user-select: none;
      }
    }
  }
</style>
