<!-- @deprecated - using MultimediaClipperContentScript instead -->
<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import FullScreenOverlay from "@21n/ui/elements/modal/FullScreenOverlay.svelte";
  let {
    colors = []
  }: {
    colors?: string[];
  } = $props();
  function isMultimedia(element) {
    return (
      element.tagName === "IMG" ||
      element.tagName === "VIDEO" ||
      element.tagName === "AUDIO"
    );
  }

  let buttonPosition = $state<{ top: number; left: number } | null>(null);

  function renderClipButton(event) {
    const target = event.target as Element;
    if (isMultimedia(target)) {
      const { top, left } = target.getBoundingClientRect();
      buttonPosition = { top, left };
    }
  }

  /** Dismisses the button; saving the clip is not built yet. */
  function onClipClick(e: MouseEvent) {
    removeAll();
    e.stopPropagation();
    e.preventDefault();
  }

  function removeAll() {
    buttonPosition = null;
  }

  let mouseOverHandler: (event: Event) => void;
  let mouseLeaveHandler: (event: Event) => void;
  let trackedElements: Element[] = [];

  onMount(() => {
    mouseOverHandler = (event: Event) => renderClipButton(event);
    mouseLeaveHandler = () => removeAll();
    trackedElements = Array.from(document.querySelectorAll("img, audio"));
    trackedElements.forEach((element) => {
      element.addEventListener("mouseover", mouseOverHandler);
      element.addEventListener("mouseleave", mouseLeaveHandler);
    });
  });

  onDestroy(() => {
    trackedElements.forEach((element) => {
      element.removeEventListener("mouseover", mouseOverHandler);
      element.removeEventListener("mouseleave", mouseLeaveHandler);
    });
    trackedElements = [];
  });
</script>

<svelte:window onscroll={removeAll} onmouseup={removeAll} />

{#if buttonPosition}
  <FullScreenOverlay class="pointer-events-none">
    <UnstyledButton
      class="clip-button-container pointer-events-auto absolute rounded-sm"
      style="top: {buttonPosition.top}px; left: {buttonPosition.left}px;"
      onclick={onClipClick}
    >
      Clip
    </UnstyledButton>
  </FullScreenOverlay>
{/if}
