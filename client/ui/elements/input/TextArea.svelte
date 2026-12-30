<script lang="ts">
  import view from "@21n/ui/environment/view.store";
  import { InputStyle, type InputLabel } from "@21n/ui/elements/input/input.type";
  import InputBaseElement from "@21n/ui/elements/InputBaseElement.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import { Size } from "@21n/ui/elements/size.enum";
  import { debouncer } from "@21n/shared-utils/debounce";
  import type { HTMLTextareaAttributes } from "svelte/elements";
  let {
    size = Size.md,
    value = $bindable(),
    placeholder = undefined,
    label = undefined,
    style = InputStyle.BORDERED,
    rows = 5,
    resizable = true,
    changeCallback = () => {},
    debouncedChangeCallback,
    width = "w-full",
    isDisabled = false,
    codeEditor = false,
    isPlainContainer = false,
    bubbleKeydown = false,
    onfocus = undefined,
    onblur = undefined,
    ref = $bindable()
  }: {
    size?: Size;
    value?: any;
    placeholder?: string | undefined;
    label?: InputLabel | undefined;
    style?: InputStyle;
    rows?: number;
    resizable?: boolean;
    changeCallback?: (value: string) => void;
    debouncedChangeCallback?: (value: string) => void;
    width?: string;
    isDisabled?: boolean;
    /** Use a full-height monospace field without form chrome. */
    codeEditor?: boolean;
    /** Draw the field without a popover trigger button. */
    isPlainContainer?: boolean;
    /** Let native keydown events reach ancestors. */
    bubbleKeydown?: boolean;
    onfocus?: HTMLTextareaAttributes["onfocus"];
    onblur?: HTMLTextareaAttributes["onblur"];
    ref?: HTMLTextAreaElement;
  } = $props();
  let isFocused = $state(false);
  export function focus() {
    ref?.focus();
  }
  export function blur() {
    ref?.blur();
  }
  export function reset() {
    value = "";
  }
  let inputClasses: string =
    "text-input bg-transparent focus:outline-hidden focus:border-none";

  function stopPropagation(event: Event) {
    event.stopPropagation();
  }

  function onChange() {
    changeCallback(value);
    if (debouncedChangeCallback) debouncedChange();
  }

  const debouncedChange = debouncer(() => {
    debouncedChangeCallback?.(value);
  }, 1000);
</script>

{#snippet field()}
  <textarea
    style:max-width={codeEditor ? undefined : "unset"}
    class={codeEditor
      ? "code-editor rounded-md bg-code-surface text-code-foreground placeholder:text-code-placeholder"
      : cn(width, inputClasses, {
          "resize-none": !resizable,
          "max-w-[unset]": $view.isPortrait,
          "text-b2": size === Size.sm
        })}
    rows={codeEditor ? undefined : rows}
    bind:value
    onchange={codeEditor ? undefined : stopPropagation}
    onkeydown={codeEditor || bubbleKeydown ? undefined : stopPropagation}
    onkeyup={codeEditor ? undefined : stopPropagation}
    onblur={(event) => {
      isFocused = false;
      onblur?.(event);
    }}
    onfocus={(event) => {
      isFocused = true;
      onfocus?.(event);
    }}
    oninput={(event) => {
      if (codeEditor) {
        value = event.currentTarget.value;
      } else {
        stopPropagation(event);
      }
      onChange();
    }}
    onpaste={codeEditor ? undefined : stopPropagation}
    {placeholder}
    spellcheck={codeEditor ? false : undefined}
    disabled={isDisabled}
    bind:this={ref}
  ></textarea>
{/snippet}

{#if codeEditor}
  {@render field()}
{:else}
  <InputBaseElement {style} {label} {isFocused} {isPlainContainer}>
    {@render field()}
  </InputBaseElement>
{/if}

<style>
  .code-editor {
    box-sizing: border-box;
    margin: 0;
    width: 100%;
    height: 100%;
    min-height: 300px;
    padding: 16px;
    border: none;
    resize: none;
    font-family: 'SF Mono', Monaco, 'Cascadia Code', 'Roboto Mono', Consolas, 'Courier New', monospace;
    font-size: 14px;
    line-height: 1.5;
  }

  .code-editor:focus-visible {
    outline: 2px solid currentColor;
    outline-offset: -2px;
  }
</style>
