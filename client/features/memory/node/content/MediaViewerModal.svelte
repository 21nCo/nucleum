<script lang="ts">
  import { onDestroy } from "svelte";
  /**
   * An image or video at full size, shown in the app's modal layer when a
   * media note's image or video is opened full screen.
   */
  let {
    src,
    kind,
    label = "",
    startTime = 0,
    onClose = undefined
  }: {
    src: string;
    kind: "image" | "video";
    label?: string;
    /** Seconds a video starts at, where the note's own player was. */
    startTime?: number;
    /** Hands the video's last position back to the note's player as the viewer closes. */
    onClose?: ((seconds: number) => void) | undefined;
  } = $props();
  /** The video's position as it last played or was sought to, kept for when the viewer closes. */
  let lastTime: number | undefined;

  onDestroy(() => {
    const seconds = videoEl?.currentTime ?? lastTime;
    if (seconds !== undefined) onClose?.(seconds);
  });

  /** The viewer's video, kept outside bindings so its position stays readable as the viewer closes. */
  let videoEl: HTMLVideoElement | undefined;

  /** Starts the video where the note's player left off. */
  function seekToStart(event: Event) {
    const video = event.currentTarget as HTMLVideoElement;
    videoEl = video;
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
      ontimeupdate={(event) => (lastTime = event.currentTarget.currentTime)}
      onseeking={(event) => (lastTime = event.currentTarget.currentTime)}
    ></video>
  {/if}
</div>
