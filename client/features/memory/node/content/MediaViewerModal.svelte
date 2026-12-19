<script lang="ts">
  /**
   * An image or video at full size, shown in the app's modal layer when a
   * media note's image or video is opened full screen.
   */
  let {
    src,
    kind,
    label = ""
  }: {
    src: string;
    kind: "image" | "video";
    label?: string;
  } = $props();
</script>

<div
  class="flex w-full h-full items-center justify-center"
  data-testid="media-viewer"
>
  {#if kind === "image"}
    <img {src} alt={label} class="max-w-full max-h-full object-contain" />
  {:else}
    <!-- svelte-ignore a11y_media_has_caption -->
    <video {src} controls autoplay class="w-full max-h-full"></video>
  {/if}
</div>
