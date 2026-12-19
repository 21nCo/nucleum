<script lang="ts">
  /**
   * An image or video at full size, shown in the app's modal layer when a
   * media note's image or video is opened full screen.
   */
  let {
    src,
    kind,
    label = "",
    startTime = 0
  }: {
    src: string;
    kind: "image" | "video";
    label?: string;
    /** Seconds a video starts at, where the note's own player was. */
    startTime?: number;
  } = $props();

  /** Starts the video where the note's player left off. */
  function seekToStart(event: Event) {
    const video = event.currentTarget as HTMLVideoElement;
    if (startTime > 0) video.currentTime = startTime;
  }
</script>

<div
  class="flex w-full h-full items-center justify-center"
  data-testid="media-viewer"
>
  {#if kind === "image"}
    <img {src} alt={label} class="max-w-full max-h-full object-contain" />
  {:else}
    <!-- svelte-ignore a11y_media_has_caption -->
    <video
      {src}
      controls
      autoplay
      class="w-full max-h-full"
      onloadedmetadata={seekToStart}
    ></video>
  {/if}
</div>
