<script lang="ts">
  import {
    elementControlShape as shape,
    isBoxedCell
  } from "@21n/ui/environment/control-shape";
  import { tick, type Snippet, type Component } from "svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { InputStyle, type InputLabel } from "@21n/ui/elements/input/input.type";
  import InputBaseElement from "@21n/ui/elements/InputBaseElement.svelte";
  import { isValidHyperlink } from "@21n/shared-utils/url.utils";
  import Link from "@21n/ui/elements/text/Link.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import { debouncer } from "@21n/shared-utils/debounce";
  import KeyboardToolbar from "@21n/ui/elements/keyboardToolbar/KeyboardToolbar.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import { elementPlatform as context } from "@21n/ui/environment/element-environment.store";
  import { mount } from "@21n/ui/actions/mount.action";

  type KeyboardEventDetail = KeyboardEvent & { event: KeyboardEvent };

  let {
    value = $bindable(),
    placeholder = undefined,
    label = undefined,
    ariaLabel = undefined,
    combobox = undefined,
    style = InputStyle.BORDERED,
    size = Size.md,
    parentBackgroundIndex = 1,
    type = "text",
    id = "",
    width = undefined,
    numberInputParams = undefined,
    inlineEditor = undefined,
    icon = undefined,
    hasControls = false,
    isShowSaveControl = false,
    fieldSize = undefined,
    isBoxed = false,
    cellEdges = "both",
    isShowClearControl = false,
    saveControlLabel = "Save",
    cancelControlLabel = undefined,
    isPreventDefaultOnEnter = false,
    isRounded = false,
    height = undefined,
    isPreventKeyboardToolbar = false,
    isPreserveKeyboardToolbar = false,
    isAccentBackground = false,
    testId = undefined,
    isDisabled = false,
    isReadOnly = false,
    isPlainContainer = false,
    bubbleKeydown = false,
    children = undefined,
    onBlur = undefined,
    onCancel = undefined,
    onChange = undefined,
    onClear = undefined,
    onDebouncedChange = undefined,
    onEnter = undefined,
    onFocus = undefined,
    onInput = undefined,
    onKeydown = undefined,
    onKeyup = undefined,
    onMount = undefined,
    onPaste = undefined,
    onSave = undefined
  }: {
    value?: any;
    placeholder?: string | undefined;
    label?: InputLabel | undefined;
    /** Accessible name of the input when no visible label names it. */
    ariaLabel?: string | undefined;
    /**
     * Makes a text field the combobox of an open list of choices: `listId` is
     * the list's element id and `activeId` that of its highlighted choice.
     */
    combobox?: { listId: string; activeId?: string | undefined } | undefined;
    style?: InputStyle;
    size?: Size;
    parentBackgroundIndex?: number;
    type?: string;
    id?: string;
    width?: string | undefined;
    numberInputParams?: { min: number; max: number; step: number } | undefined;
    inlineEditor?: Component<any>;
    icon?: string | undefined;
    hasControls?: boolean;
    isShowSaveControl?: boolean;
    /**
     * Height of the field as a standard control: extra small 24px, small
     * 32px, medium 40px, matching buttons of the same size.
     */
    fieldSize?: Size.xs | Size.sm | Size.md;
    /** In the boxed app style, a cell as tall as its row with side borders only. */
    isBoxed?: boolean;
    /** As a boxed cell that ends its row, only the start border: the row's edge is its end. */
    cellEdges?: "both" | "start";
    isShowClearControl?: boolean;
    saveControlLabel?: string;
    cancelControlLabel?: string | undefined;
    isPreventDefaultOnEnter?: boolean;
    isRounded?: boolean;
    height?: string | undefined;
    isPreventKeyboardToolbar?: boolean;
    isPreserveKeyboardToolbar?: boolean;
    isAccentBackground?: boolean;
    testId?: string | undefined;
    isDisabled?: boolean;
    isReadOnly?: boolean;
    /** Draws the field without the popover trigger button around the text box. */
    isPlainContainer?: boolean;
    /** Lets native keydown events from password and number fields reach ancestors. */
    bubbleKeydown?: boolean;
    children?: Snippet | undefined;
    onBlur?: ((event: CustomEvent<void>) => void) | undefined;
    onCancel?:
      ((event: CustomEvent<{ event?: MouseEvent }>) => void) | undefined;
    onChange?: ((event: CustomEvent<any>) => void) | undefined;
    onClear?: (() => void) | undefined;
    onDebouncedChange?: ((event: CustomEvent<any>) => void) | undefined;
    onEnter?:
      | ((event: CustomEvent<{ value?: any; event: KeyboardEvent }>) => void)
      | undefined;
    onFocus?: ((event: CustomEvent<void>) => void) | undefined;
    onInput?: ((event: CustomEvent<{ value: any }>) => void) | undefined;
    onKeydown?: ((event: CustomEvent<KeyboardEventDetail>) => void) | undefined;
    onKeyup?:
      | ((event: CustomEvent<{ value: any; event: KeyboardEvent }>) => void)
      | undefined;
    onMount?: ((event: CustomEvent<void>) => void) | undefined;
    onPaste?: ((event: ClipboardEvent | CustomEvent<any>) => void) | undefined;
    onSave?:
      | ((event: CustomEvent<{ event: MouseEvent; value: any }>) => void)
      | undefined;
  } = $props();

  const resolvedCancelControlLabel = $derived(
    cancelControlLabel ?? (isShowSaveControl ? "Cancel" : "Clear")
  );
  let isFocused = $state(false);
  let inputRef = $state<any>();
  let isValidLink = $state(false);
  let onBlurCallback = onBlur;
  let isCompositionEscape = false;

  $effect(() => {
    onBlurCallback = onBlur;
  });

  export async function focus() {
    await tick();
    if (inputRef) inputRef.focus();
  }

  /** Focuses the field and selects its text, such as to rename. */
  export async function select() {
    await tick();
    inputRef?.focus();
    inputRef?.select();
  }

  export function blur() {
    if (inputRef) inputRef.blur();
  }

  export function reset() {
    value = "";
  }

  const isCell = $derived(isBoxedCell(isBoxed, $shape));
  const resolvedHeight = $derived(
    height ??
      (isCell
        ? "h-full"
        : fieldSize === Size.xs
          ? "h-6"
          : fieldSize === Size.sm
            ? "h-8"
            : fieldSize === Size.md
              ? "h-10"
              : style === InputStyle.PLAIN
                ? ""
                : "h-11")
  );
  const inputClasses = $derived.by(() => {
    let classes =
      "text-input w-full bg-transparent focus:outline-none focus:border-none";
    if (style != InputStyle.PLAIN) {
      classes += " text-fgs2";
    }
    return classes;
  });
  const isLinkType = $derived(
    type === "url" || type === "link" || type === "email"
  );

  $effect(() => {
    if (isLinkType) {
      isValidLink = isValidHyperlink(value);
      return;
    }
    isValidLink = false;
  });

  function emitInputChange() {
    const inputEvent = new CustomEvent<{ value: any }>("input", {
      detail: { value }
    });
    if (typeof onInput === "function") {
      onInput(inputEvent);
    }

    const changeEvent = new CustomEvent<any>("change", { detail: value });
    if (typeof onChange === "function") {
      onChange(changeEvent);
    }

    debouncedChangeEvent();
  }

  const debouncedChangeEvent = debouncer(() => {
    const debouncedChange = new CustomEvent<any>("debouncedChange", {
      detail: value
    });
    if (typeof onDebouncedChange === "function") {
      onDebouncedChange(debouncedChange);
    }
  }, 1000);

  function createKeyboardEventDetail(
    event: KeyboardEvent
  ): KeyboardEventDetail {
    return new Proxy(event as KeyboardEvent, {
      get(target, prop) {
        if (prop === "event") return target;
        const value = Reflect.get(target, prop, target);
        if (typeof value === "function") {
          return value.bind(target);
        }
        return value;
      }
    }) as KeyboardEventDetail;
  }

  /** Some browsers name a key an input method takes "Process", not "Escape". */
  function isEscapeKey(event: KeyboardEvent) {
    return event.key === "Escape" || event.code === "Escape";
  }

  /**
   * An Escape an input method took stays its own until the key is released:
   * the repeats of a held key can arrive after the composition has ended, and
   * neither the field's owner nor the page around it acts on them.
   */
  function emitKeyDown(event: KeyboardEvent) {
    if (isEscapeKey(event)) {
      if (event.repeat && isCompositionEscape) {
        event.stopPropagation();
        return;
      }
      isCompositionEscape = event.isComposing || event.keyCode === 229;
    }
    const keydownEvent = new CustomEvent<KeyboardEventDetail>("keydown", {
      detail: createKeyboardEventDetail(event)
    });
    if (typeof onKeydown === "function") {
      onKeydown(keydownEvent);
    }
  }

  function emitFocus() {
    const focusEvent = new CustomEvent<void>("focus");
    if (typeof onFocus === "function") {
      onFocus(focusEvent);
    }
  }

  function handleIsolatedKeydown(event: KeyboardEvent) {
    if (!bubbleKeydown) event.stopPropagation();
    emitKeyDown(event);
  }

  function emitBlur() {
    const blurEvent = new CustomEvent<void>("blur");
    const callback = onBlurCallback;
    setTimeout(() => {
      if (typeof callback !== "function") return;
      callback(blurEvent);
    }, 0);
  }

  function emitSave(event: MouseEvent) {
    const saveEvent = new CustomEvent<{ event: MouseEvent; value: any }>(
      "save",
      {
        detail: { event, value }
      }
    );
    if (typeof onSave === "function") {
      onSave(saveEvent);
    }
  }

  function emitCancel(event?: MouseEvent) {
    const cancelEvent = new CustomEvent<{ event?: MouseEvent }>("cancel", {
      detail: { event }
    });
    if (typeof onCancel === "function") {
      onCancel(cancelEvent);
    }
  }

  function emitClear() {
    if (typeof onClear === "function") {
      onClear();
    }
  }

  /**
   * Escape leaves the field, unless an input method took the key to close its
   * suggestions; its key up can arrive after the composition has ended, so
   * the key down decides. The field's owner does not hear of that release.
   */
  function handleKeyUp(event: KeyboardEvent) {
    if (isCompositionEscape && isEscapeKey(event)) {
      isCompositionEscape = false;
      return;
    }
    if (event.key === "Enter") {
      const enterEvent = new CustomEvent<{ value: any; event: KeyboardEvent }>(
        "enter",
        { detail: { value, event } }
      );
      if (typeof onEnter === "function") {
        onEnter(enterEvent);
      }
    } else if (event.key === "Escape") {
      inputRef?.blur();
      emitBlur();
    }
    const keyupEvent = new CustomEvent<{ value: any; event: KeyboardEvent }>(
      "keyup",
      { detail: { value, event } }
    );
    if (typeof onKeyup === "function") {
      onKeyup(keyupEvent);
    }
  }

  function onInputBlur(event: FocusEvent) {
    if (isLinkType) {
      isValidLink = isValidHyperlink(value);
    }
    if (
      isShowClearControl &&
      (event.relatedTarget as HTMLElement | null)?.id === "input-cancel-control"
    ) {
      return;
    }
    isFocused = false;
    emitBlur();
  }

  function blurActiveElement() {
    const activeElement = document.activeElement as HTMLElement | null;
    activeElement?.blur?.();
  }

  function focusInput() {
    isFocused = true;
    requestAnimationFrame(() => {
      inputRef?.focus();
    });
  }
</script>

{#if inlineEditor}
  {@const InlineEditor = inlineEditor}
  <div class={inputClasses} data-testid={testId}>
    <InlineEditor
      {id}
      bind:content={value}
      {placeholder}
      onKeydown={(event: CustomEvent<any>) => {
        const keyboardEvent = event.detail;
        if (isPreventDefaultOnEnter && keyboardEvent.key === "Enter") {
          keyboardEvent.preventDefault();
          const enterEvent = new CustomEvent<{ event: KeyboardEvent }>(
            "enter",
            {
              detail: { event: keyboardEvent }
            }
          );
          onEnter?.(enterEvent);
        } else {
          const keydownEvent = new CustomEvent<KeyboardEventDetail>("keydown", {
            detail: createKeyboardEventDetail(keyboardEvent)
          });
          onKeydown?.(keydownEvent);
        }
      }}
      onKeyup={(event: CustomEvent<any>) => {
        onKeyup?.(event);
      }}
      onFocus={() => {
        emitFocus();
      }}
      onBlur={() => {
        emitBlur();
      }}
      onChange={(event: CustomEvent<any>) => {
        onChange?.(event);
      }}
      onDebouncedChange={(event: CustomEvent<any>) => {
        onDebouncedChange?.(event);
      }}
      onEnter={(event: CustomEvent<any>) => {
        onEnter?.(event);
      }}
      onPaste={(event: CustomEvent<any>) => {
        onPaste?.(event);
      }}
    />
  </div>
{:else}
  <InputBaseElement
    {style}
    parentBgIndex={parentBackgroundIndex}
    {isFocused}
    {label}
    {isCell}
    {cellEdges}
    {width}
    {isPlainContainer}
    size={fieldSize === Size.xs || fieldSize === Size.sm ? Size.sm : Size.md}
    class={cn(resolvedHeight, { "!rounded-full": isRounded })}
  >
    {#if type === "password"}
      <input
        {id}
        data-testid={testId}
        class={inputClasses}
        bind:value
        onchange={(event) => event.stopPropagation()}
        onkeydown={handleIsolatedKeydown}
        onkeyup={(event) => event.stopPropagation()}
        onpaste={(event) => {
          event.stopPropagation();
          onPaste?.(event);
        }}
        oninput={(event) => {
          event.stopPropagation();
          emitInputChange();
        }}
        type="password"
        onblur={() => {
          isFocused = false;
          emitBlur();
        }}
        onfocus={() => {
          isFocused = true;
          emitFocus();
        }}
        {placeholder}
        aria-label={ariaLabel}
        disabled={isDisabled}
        bind:this={inputRef}
        autocomplete="off"
      />
    {:else if type === "number"}
      <input
        {id}
        data-testid={testId}
        class={inputClasses}
        bind:value
        onchange={(event) => event.stopPropagation()}
        onkeydown={handleIsolatedKeydown}
        onkeyup={(event) => event.stopPropagation()}
        onpaste={(event) => {
          event.stopPropagation();
          onPaste?.(event);
        }}
        onblur={() => {
          isFocused = false;
          emitBlur();
        }}
        onfocus={() => {
          isFocused = true;
          emitFocus();
        }}
        oninput={(event) => {
          event.stopPropagation();
          emitInputChange();
        }}
        type="number"
        min={numberInputParams?.min}
        max={numberInputParams?.max}
        step={numberInputParams?.step}
        {placeholder}
        aria-label={ariaLabel}
        disabled={isDisabled}
        bind:this={inputRef}
      />
    {:else}
      {#if !isFocused && isLinkType && value}
        <div class="w-full truncate">
          <div
            class="text-fgs3 h-6 w-full flex gap-2 items-center justify-start"
            onclick={focusInput}
            role="button"
            tabindex="0"
            onkeydown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                focusInput();
              }
            }}
          >
            {#if isValidLink}
              <Icon
                icon={type === "email" ? "at" : "link"}
                size={Size.sm}
                class="stroke-fgs3"
              />
              <span
                class="min-w-0 w-3/4 max-w-fit truncate flex justify-start"
                role="presentation"
                onmousedown={(event) => event.stopPropagation()}
              >
                <Link
                  href={value}
                  label={value}
                  isEnforeHttpIfMatchPattern={true}
                />
              </span>
            {:else}
              {value}
            {/if}
          </div>
        </div>
      {:else}
        {#if icon}
          <Icon {icon} size={Size.sm} class="stroke-fgs3" />
        {/if}
        <input
          {id}
          data-testid={testId}
          class={cn(inputClasses, {
            "h-7": hasControls,
            "h-12 text-h3": size === Size.lg,
            "placeholder:text-bgs3 placeholder:opacity-70": isAccentBackground
          })}
          bind:value
          onpaste={(event) => {
            event.stopPropagation();
            onPaste?.(event);
          }}
          onchange={(event) => event.stopPropagation()}
          onkeydown={emitKeyDown}
          onkeyup={(event) => {
            event.stopPropagation();
            handleKeyUp(event);
          }}
          onblur={onInputBlur}
          onfocus={() => {
            isFocused = true;
            emitFocus();
          }}
          oninput={(event) => {
            event.stopPropagation();
            emitInputChange();
          }}
          {placeholder}
          aria-label={ariaLabel}
          role={combobox ? "combobox" : undefined}
          aria-expanded={combobox ? "true" : undefined}
          aria-autocomplete={combobox ? "list" : undefined}
          aria-controls={combobox?.listId}
          aria-activedescendant={combobox?.activeId}
          disabled={isDisabled}
          readonly={isReadOnly}
          bind:this={inputRef}
          autocomplete="off"
          tabindex={isDisabled ? -1 : 0}
          {...type ? { type } : {}}
          use:mount={() => {
            const mountEvent = new CustomEvent<void>("mount");
            if (typeof onMount === "function") {
              onMount(mountEvent);
            }
          }}
        />
      {/if}
      {#if isShowSaveControl || isShowClearControl}
        <div class="flex shrink-0 items-center gap-0.5">
          {#if isShowSaveControl}
            <Button
              id="input-save-control"
              icon="check"
              size={Size.xs}
              style={ButtonStyle.GHOST}
              isSquare={true}
              ariaLabel={saveControlLabel}
              onmousedown={(event) => event.preventDefault()}
              onclick={(event) => emitSave(event)}
            />
          {/if}
          <Button
            id="input-cancel-control"
            icon="cross"
            size={Size.xs}
            style={ButtonStyle.GHOST}
            isSquare={true}
            ariaLabel={resolvedCancelControlLabel}
            onmousedown={(event) => event.preventDefault()}
            onclick={(event) => {
              event.stopPropagation();
              if (isShowClearControl) emitClear();
              emitCancel(event);
            }}
          />
        </div>
      {/if}
    {/if}
    {@render children?.()}
  </InputBaseElement>
{/if}
{#if isPreserveKeyboardToolbar || (!isPreventKeyboardToolbar && isFocused)}
  <KeyboardToolbar class="bg-bgs2 h-14 px-4 flex items-center justify-between">
    <div class="flex items-center justify-center gap-2"></div>
    <div class="flex items-center justify-center gap-2">
      <Button
        icon="cross"
        label="clear"
        parentBgIndex={2}
        size={Size.sm}
        style={ButtonStyle.DEFAULT}
        isPreventMinWidth={true}
        onclick={() => {
          value = "";
          emitClear();
          emitCancel();
        }}
        onmousedown={(event) => event.preventDefault()}
      />
      <Button
        icon="chevron-down"
        label="close"
        parentBgIndex={2}
        size={Size.sm}
        style={ButtonStyle.DEFAULT}
        isPreventMinWidth={true}
        onclick={blurActiveElement}
      />
    </div>
  </KeyboardToolbar>
{/if}
