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
    debouncedChangeCallback = () => {},
    width = "w-full",
    isDisabled = false,
    nativeAttributes = undefined,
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
    /** Render a native textarea using caller-provided styling and events. */
    nativeAttributes?: Omit<HTMLTextareaAttributes, "value">;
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
    "text-input bg-transparent focus:outline-none focus:border-none";

  function stopPropagation(event: Event) {
    event.stopPropagation();
  }

  function onChange() {
    changeCallback(value);
    debouncedChange();
  }

  const debouncedChange = debouncer(() => {
    debouncedChangeCallback(value);
  }, 1000);
</script>

{#if nativeAttributes}
  <textarea {...nativeAttributes} bind:value bind:this={ref}></textarea>
{:else}
  <InputBaseElement {style} {label} {isFocused}>
    <textarea
      style="max-width:unset;"
      class={cn(width, inputClasses, {
        "resize-none": !resizable,
        "max-w-[unset]": $view.isPortrait,
        "text-b2": size === Size.sm
      })}
      {rows}
      bind:value
      onchange={stopPropagation}
      onkeydown={stopPropagation}
      onkeyup={stopPropagation}
      onblur={() => {
        isFocused = false;
      }}
      onfocus={() => {
        isFocused = true;
      }}
      oninput={(event) => {
        stopPropagation(event);
        onChange();
      }}
      onpaste={stopPropagation}
      {placeholder}
      disabled={isDisabled}
      bind:this={ref}
    />
  </InputBaseElement>
{/if}
