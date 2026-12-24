<svelte:options runes={true} />

<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import { onMount } from "svelte";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import { MemotronAction } from "@nucleum/features/memory/memory-action.enum";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { isRightDrawerOnFront } from "@21n/ui/actions/interaction-dom";

  /**
   * Whether a paste lands in a text field. It reads the element the paste
   * started from, not `event.target`: a paste inside a shadow root, such as
   * a field in a dev overlay's custom element, reaches the window with the
   * shadow host as its target.
   */
  function isPasteIntoTextField(event: ClipboardEvent) {
    const origin = event.composedPath?.()[0] ?? event.target;
    if (!(origin instanceof HTMLElement)) return false;
    return (
      origin.nodeName === "INPUT" ||
      origin.nodeName === "TEXTAREA" ||
      origin.isContentEditable ||
      origin.classList.contains("text-input") ||
      origin.classList.contains("inline-markdown")
    );
  }

  /**
   * Offers to capture a paste from outside a text field. The app behind a
   * right-side drawer ignores paste and drag input.
   */
  function handlePaste(event: ClipboardEvent) {
    if (isRightDrawerOnFront()) return;
    try {
      if (!$appStore.isDnDPageActive && !isPasteIntoTextField(event)) {
        requireCommandHost().runAction(MemotronAction.PASTE_CONFIRMATION, {
          componentParams: {
            event
          }
        });
        event.preventDefault();
      }
    } catch (error) {
      logger.error(error);
    }
  }

  function handleDragEnter(event: DragEvent) {
    if (isRightDrawerOnFront()) return;
    if (
      !event.relatedTarget &&
      !$appStore.isDnDPageActive &&
      event.dataTransfer?.effectAllowed !== "move"
    ) {
      requireCommandHost().runAction(MemotronAction.CAPTURE_DND);
    }
  }

  function handleDragLeave(event: DragEvent) {
    if (isRightDrawerOnFront()) return;
    if (
      !event.relatedTarget &&
      !$appStore.isDnDPageActive &&
      !window.location.pathname.includes("/tab")
    ) {
      navigation.closeResource({
        id: MemotronAction.CAPTURE_DND,
        accessMode: AccessMode.PAGE
      });
    }
  }

  onMount(() => {
    document.addEventListener("dragenter", handleDragEnter);
    document.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("paste", handlePaste);
    return () => {
      document.removeEventListener("dragenter", handleDragEnter);
      document.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("paste", handlePaste);
    };
  });
</script>
