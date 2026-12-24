<script lang="ts">
  import InlineMarkdownTextInput from "@nucleum/features/memory/markdown/content/InlineMarkdownTextInput.svelte";
  import type { IActiveCaptureStore } from "@nucleum/features/memory/capture/capture.store";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import { cn } from "@21n/ui/environment/presentation";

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
    onDebouncedChange={() => {
      void captureStore.persistLabel();
    }}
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
