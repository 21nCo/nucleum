<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";

  /**
   * Shows an image or video over the whole app on a dark backdrop. Escape,
   * the close button or a click on the backdrop closes it.
   */
  let {
    src,
    kind,
    label = "",
    onClose
  }: {
    src: string;
    kind: "image" | "video";
    label?: string;
    onClose: () => void;
  } = $props();

  let dialog = $state<HTMLDivElement | undefined>();

  /** Mounts the overlay on the body, out of any clipped or transformed parent. */
  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy: () => node.remove() };
  }

  $effect(() => {
    dialog?.focus();
  });
</script>

<svelte:window
  onkeydown={(event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
    }
  }}
/>

<div
  bind:this={dialog}
  use:portal
  role="dialog"
  aria-modal="true"
  aria-label={label || (kind === "image" ? "Image" : "Video")}
  tabindex="-1"
  class="fixed inset-0 z-[1000] outline-none flex items-center justify-center px-20 py-16"
  data-testid="media-overlay"
  onclick={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}
  onkeydown={() => {}}
>
  <div class="absolute inset-0 bg-fgs1 opacity-90 pointer-events-none"></div>
  <button
    type="button"
    aria-label="Close"
    class="absolute top-4 right-4 flex items-center justify-center w-10 h-10 rounded-full bg-fgs2 hover:bg-fgs3 outline-none focus-visible:ring-2 focus-visible:ring-bgs4"
    onclick={onClose}
  >
    <Icon icon="cross" size={Size.sm} class="stroke-bgs1 text-bgs1" />
  </button>
  {#if kind === "image"}
    <img
      {src}
      alt={label}
      class="relative max-w-full max-h-full object-contain rounded-lg shadow-2xl"
    />
  {:else}
    <!-- svelte-ignore a11y_media_has_caption -->
    <video
      {src}
      controls
      autoplay
      class="relative w-full max-w-6xl max-h-full rounded-lg shadow-2xl bg-fgs1"
    ></video>
  {/if}
  {#if label}
    <span
      class="absolute bottom-4 left-1/2 -translate-x-1/2 max-w-[80%] truncate text-b3 text-bgs4"
    >
      {label}
    </span>
  {/if}
</div>
