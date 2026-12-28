<script lang="ts">
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import { tick, untrack } from "svelte";
  import { fromAction } from "svelte/attachments";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import Button from "@21n/ui/elements/button/Button.svelte";

  import { Size } from "@21n/ui/elements/size.enum";
  import { keyboardShortcuts } from "@nucleum/shared-state/shortcuts/shortcuts.store";
  import type { IKeyboardShortcut } from "@21n/ui/elements/keyboard/shortcut.type";
  import {
    KeyboardKey,
    ModifierKey
  } from "@21n/ui/elements/keyboard/keyboard.type";
  import { OperatingSystem } from "@nucleum/client/runtime/context.type";
  import context from "@nucleum/client/runtime/context.store";
  import {
    resolveShortcutText,
    resolveModifiers
  } from "@21n/ui/elements/keyboard/shortcut.utils";
  import { tooltip } from "@21n/ui/actions/popover.action";
  import { elementShortcutState } from "@21n/ui/hosts/shortcut-host";
  let {
    action,
    shortcut,
    onError = undefined
  }: {
    action: string;
    shortcut: IKeyboardShortcut;
    onError?: ((event: CustomEvent<string>) => void) | undefined;
  } = $props();
  let isConfigurationInProgress = $state(false);
  let isSaving = false;
  let value = $state("");
  let key = $state("");
  let modifiers = $state<ModifierKey[]>([]);
  let inputRef = $state<TextInput>();
  let triggerRef = $state<HTMLButtonElement>();
  const initialShortcutRevision = untrack(() => $elementShortcutState.revision);
  let savedShortcut = $derived(
    $elementShortcutState.revision === initialShortcutRevision
      ? shortcut
      : keyboardShortcuts.resolveShortcutForAction(action)
  );
  const savedShortcutText = $derived(
    savedShortcut?.key
      ? resolveShortcutText({ ...savedShortcut, os: $context.os })
      : ""
  );
  const actionDetails = $derived(requireCommandHost().resolveAction(action));
  const systemShortcuts = $derived.by(() => resolveSystemShortcuts());

  $effect(() => {
    if (isConfigurationInProgress) return;
    value = savedShortcutText;
  });

  function resolveSystemShortcuts() {
    let primaryModifier = ModifierKey.CTRL;
    if ($context.os === OperatingSystem.MACOS)
      primaryModifier = ModifierKey.META;

    return [
      {
        key: "p",
        modifiers: [primaryModifier]
      },
      {
        key: "c",
        modifiers: [primaryModifier]
      },
      {
        key: "v",
        modifiers: [primaryModifier]
      },
      {
        key: "s",
        modifiers: [primaryModifier]
      },
      {
        key: "z",
        modifiers: [primaryModifier]
      },
      {
        key: "t",
        modifiers: [primaryModifier]
      },
      {
        key: "z",
        modifiers: [primaryModifier, ModifierKey.SHIFT]
      }
    ];
  }
  function onKeydown(event: KeyboardEvent) {
    if (event.key === KeyboardKey.ESCAPE) {
      cancelRecordingOnEscape(event);
      return;
    }
    event.stopPropagation();
    if (
      event.key === KeyboardKey.TAB &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      return;
    }
    event.preventDefault();
    if (event.key === KeyboardKey.ENTER) {
      if (!event.repeat) void accept();
      return;
    }
    if (Object.values(ModifierKey).every((key) => key !== event.key)) {
      modifiers = resolveModifiers(event);
      key = event.key;
      value = resolveShortcutText({
        key,
        modifiers,
        os: $context.os
      });
      isValidConfiguration();
    }
  }
  function isValidConfiguration() {
    if (!key || !modifiers) {
      const errorEvent = new CustomEvent<string>("error", {
        detail: "Invalid shortcut"
      });
      onError?.(errorEvent);
      return false;
    }
    if (
      systemShortcuts.some(
        (x) =>
          x.key === key &&
          x.modifiers.length === modifiers.length &&
          x.modifiers.every((y) => modifiers.includes(y))
      )
    ) {
      const errorEvent = new CustomEvent<string>("error", {
        detail: "This is a system shortcut. Please use some other shortcut."
      });
      onError?.(errorEvent);
      return false;
    }
    return true;
  }
  function reset() {
    value = "";
    key = "";
    modifiers = [];
  }
  function startRecording() {
    if (isSaving) return;
    reset();
    isConfigurationInProgress = true;
    void inputRef?.focus();
  }

  async function stopRecording() {
    isConfigurationInProgress = false;
    await tick();
    triggerRef?.focus();
  }

  function cancelRecordingOnEscape(event: KeyboardEvent) {
    if (event.key !== KeyboardKey.ESCAPE) return;
    event.preventDefault();
    event.stopPropagation();
    void stopRecording();
  }

  /** Cancels a draft when focus moves out without moving focus back. */
  function onRecorderFocusOut(
    event: FocusEvent & { currentTarget: HTMLDivElement }
  ) {
    if (!event.relatedTarget && !event.currentTarget.ownerDocument.hasFocus()) {
      return;
    }
    if (
      isConfigurationInProgress &&
      !(
        event.relatedTarget instanceof Node &&
        event.currentTarget.parentElement?.contains(event.relatedTarget)
      )
    ) {
      isConfigurationInProgress = false;
    }
  }

  /** Keeps recorder keys local while preserving native button behavior. */
  function onControlKeydown(event: KeyboardEvent) {
    if (event.key === KeyboardKey.ESCAPE) {
      cancelRecordingOnEscape(event);
      return;
    }
    event.stopPropagation();
    if (event.altKey || event.ctrlKey || event.metaKey) event.preventDefault();
  }

  /** Keeps pointer focus in the recorder even when native buttons do not take it. */
  function onControlMouseDown(event: MouseEvent) {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    if (!button) return;
    event.preventDefault();
    button.focus();
  }

  async function accept() {
    if (isSaving || !isValidConfiguration()) return;
    const nextShortcut = { key, modifiers: [...modifiers] };
    const shortcutRevision = $elementShortcutState.revision;
    isSaving = true;
    void stopRecording();
    let saved: boolean;
    try {
      saved = (await keyboardShortcuts.saveShortcut(action, nextShortcut)).ok;
    } catch {
      saved = false;
    } finally {
      isSaving = false;
    }
    if (saved) {
      if ($elementShortcutState.revision === shortcutRevision) {
        savedShortcut = nextShortcut;
      }
    } else {
      onError?.(
        new CustomEvent<string>("error", {
          detail: "Could not save the shortcut. Please try again."
        })
      );
    }
  }
</script>

{#if actionDetails}
  <div class="flex items-center justify-between gap-2 w-full sm:gap-8">
    <span class="text-b2">
      {actionDetails?.label}
    </span>
    <div
      class="shortcut-recorder relative flex h-10 w-60 min-w-0 items-center justify-center rounded-md bg-bgs2 p-2 text-fgs2"
    >
      {#if !isConfigurationInProgress}
        <UnstyledButton
          bind:ref={triggerRef}
          type="button"
          class="absolute inset-0 rounded-md"
          aria-label={`Record shortcut for ${actionDetails.label}${savedShortcutText ? `, ${savedShortcutText}` : ""}`}
          onclick={startRecording}
          onkeydown={(event) => {
            if (
              event.repeat &&
              (event.key === KeyboardKey.ENTER ||
                event.key === KeyboardKey.ESCAPE)
            ) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          {@attach fromAction(tooltip, () => ({ text: "Record shortcut" }))}
        />
      {/if}
      <div
        class="w-32 min-w-0"
        inert={!isConfigurationInProgress}
        onfocusout={onRecorderFocusOut}
      >
        <TextInput
          bind:this={inputRef}
          bind:value
          ariaLabel={`Shortcut for ${actionDetails.label}`}
          placeholder="record shortcut"
          style={InputStyle.PLAIN}
          isPlainContainer
          isPreventKeyboardToolbar
          tabIndex={-1}
          onKeydown={(event) => onKeydown(event.detail.event)}
          onPaste={(event) => event.preventDefault()}
        />
      </div>
      {#if isConfigurationInProgress}
        {@const parentBgIndex = 2}
        <div
          class="flex shrink-0 gap-1"
          role="presentation"
          onfocusout={onRecorderFocusOut}
          onkeydowncapture={onControlKeydown}
          onmousedown={onControlMouseDown}
        >
          <Button
            ariaLabel="Clear"
            tooltip="Clear"
            size={Size.sm}
            {parentBgIndex}
            icon="cross"
            onclick={() => {
              if (!key) {
                void stopRecording();
                return;
              }
              reset();
              void inputRef?.focus();
            }}
          />
          <span data-testid="shortcut-accept">
            <Button
              ariaLabel="Accept"
              tooltip="Accept"
              icon="check-circle"
              size={Size.sm}
              {parentBgIndex}
              onclick={() => void accept()}
            />
          </span>
          <Button
            ariaLabel="Reset to old value"
            tooltip="Reset to old value"
            icon="reload"
            size={Size.sm}
            {parentBgIndex}
            onclick={stopRecording}
          />
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .shortcut-recorder :global(input) {
    caret-color: transparent;
    text-align: center;
  }
</style>
