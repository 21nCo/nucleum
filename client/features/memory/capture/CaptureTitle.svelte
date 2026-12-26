<script lang="ts">
  import InlineMarkdownTextInput from "@nucleum/features/memory/markdown/content/InlineMarkdownTextInput.svelte";
  import type { IActiveCaptureStore } from "@nucleum/features/memory/capture/capture.store";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import { cn } from "@21n/ui/environment/presentation";
  import { logger } from "@nucleum/client/runtime/logging/logger";

  let {
    captureStore,
    isHomeContext = false,
    onFocusBody = undefined
  }: {
    captureStore: IActiveCaptureStore;
    isHomeContext?: boolean;
    onFocusBody?: (() => void) | undefined;
  } = $props();

  function focusBody() {
    onFocusBody?.();
  }

  function persistLabel() {
    if ($captureStore.isSaving || $captureStore.isAvoidSaveLeaks) return;
    if (captureStore.isLabelOfSavedNote()) return;
    logger.log({
      at: "CaptureTitle.persistLabel",
      captureId: $captureStore.id,
      label: $captureStore.label
    });
    captureStore.modify(
      { label: $captureStore.label },
      { isPreventBackPropagation: true }
    );
  }
</script>

<div
  class={cn("font-medium w-full", {
    "text-h3": !isHomeContext,
    "text-h4": isHomeContext
  })}
>
  <TextInput
    bind:value={$captureStore.label}
    style={InputStyle.PLAIN}
    id="capture-title"
    inlineEditor={InlineMarkdownTextInput}
    placeholder="Title"
    isPreventDefaultOnEnter={true}
    onChange={() => {
      captureStore.onLabelChanges();
    }}
    onDebouncedChange={persistLabel}
    onEnter={() => {
      focusBody();
      captureStore.refreshEmptyState();
    }}
    onKeydown={(e) => {
      const event = e.detail;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        focusBody();
      }
    }}
  />
</div>
