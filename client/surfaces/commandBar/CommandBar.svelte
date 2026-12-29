<script module lang="ts">
  import { get } from "svelte/store";
  import modalEvent from "@nucleum/shell/overlays/modal.store";
  import { Action } from "@nucleum/client/config/action.enum";
  import account from "@nucleum/client/runtime/account/account.store";
  import { appEvents } from "@nucleum/shared-state/events/app-events.store";
  import { GlobalEvent } from "@nucleum/shared-state/events/event.enum";

  /** The super bar on screen, which can be a newer one than the bar that saved a note. */
  let mountedBar: { clear: () => void; close: () => void; isNoteMode: () => boolean } | undefined;

  /** The in-memory note draft survives replacement of the command bar. */
  let noteDraft = $state<{ text: string; saving: boolean } | undefined>();
  if (typeof window !== "undefined") {
    let userId = account.get()?.userId;
    let dataMode = account.get()?.dataMode;
    account.subscribe((current) => {
      if (userId !== current?.userId || dataMode !== current?.dataMode) {
        noteDraft = undefined;
        mountedBar?.clear();
        const shown = get(modalEvent);
        if (shown.path === Action.CMD) modalEvent.notify({ ...shown, componentParams: undefined });
        userId = current?.userId;
        dataMode = current?.dataMode;
      }
    });
    appEvents.subscribe(({ event }) => {
      if (event === GlobalEvent.USER_LOGIN) noteDraft = undefined;
    });
  }
</script>

<script lang="ts">
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import { onDestroy, onMount } from "svelte";
  import { ActionType } from "@nucleum/client/config/action.type";
  import type { IAction } from "@nucleum/shared-state/commands/action.type";
  import SearchActionResults from "@nucleum/surfaces/commandBar/SearchActionResults.svelte";
  import CmdResults from "@nucleum/surfaces/commandBar/CmdResults.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { resolveModalOnFront } from "@21n/ui/actions/interaction-dom";

  import view from "@21n/ui/environment/view.store";
  import { Display } from "@21n/ui/elements/display.enum";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import UnstyledTextInput from "@21n/ui/elements/input/UnstyledTextInput.svelte";
  import ShortcutText from "@21n/ui/elements/text/ShortcutText.svelte";
  import context from "@nucleum/client/runtime/context.store";
  import { Embed, OperatingSystem } from "@nucleum/client/runtime/context.type";
  import { keyboardShortcuts } from "@nucleum/shared-state/shortcuts/shortcuts.store";
  import { renderMdAsHtml } from "@21n/ui/elements/markdown/markdown.utils";
  import { resolveShortcutText } from "@21n/ui/elements/keyboard/shortcut.utils";
  import { KeyboardKey } from "@21n/ui/elements/keyboard/keyboard.type";
  import KeyboardToolbar from "@21n/ui/elements/keyboardToolbar/KeyboardToolbar.svelte";
  import { fly } from "svelte/transition";
  import { quadInOut } from "svelte/easing";
  import {
    resolveCommandsPrefix,
    resolveNotePrefix,
    SUPER_BAR_NOTE_PREFIX,
    type SuperBarEntry,
    type SuperBarScope
  } from "@nucleum/surfaces/commandBar/super-bar";
  import { contextActions } from "@nucleum/shell/topNav/contextZone/context-actions";
  import { properCase } from "@21n/shared-utils/text.utils";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import {
    isTrashedResource,
    resolveProductResources,
    resolveResourceIcon
  } from "@nucleum/datafn/resource.utils";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import { saveQuickNote } from "@nucleum/features/memory/capture/capture-persistence";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import {
    liveResource,
    resolvePlainResourceLabel
  } from "@nucleum/shell/topNav/tabs/live-resource";

  let {
    command = undefined,
    commandType = undefined,
    componentParams = undefined,
    scope = "all"
  }: {
    command?: string | undefined;
    commandType?: ActionType | undefined;
    componentParams?: any;
    /** `search` opens the super bar on search results only. */
    scope?: SuperBarScope;
  } = $props();
  let query = $state("");
  let inputRef = $state<HTMLInputElement | undefined>();
  let resultsRef = $state<any>();
  let isPerformingSearchAction = $state(false);
  let searchAction = $state<IAction | null>(null);
  let isFocusing = $state(false);
  let selectedKind = $state<SuperBarEntry["kind"] | undefined>(undefined);
  let isContextDismissed = $state(false);
  let mode = $state<"commands" | "note" | undefined>();
  const value = $derived(mode === "note" ? (noteDraft?.text ?? "") : query);
  const isSavingNote = $derived(mode === "note" && !!noteDraft?.saving);
  let isComposing = $state(false);
  let isDestroyed = false;
  let hasBackspaceLeftCommand = false;
  const canCaptureNote = $derived(
    scope === "all" &&
      !isPerformingSearchAction &&
      resolveProductResources($appStore.product)?.includes(Resource.node)
  );
  const activeContext = contextActions.selectedRecord;
  const activeMenu = contextActions.activeMenu;
  const contextRecord = $derived(
    $activeContext?.id ? liveResource($activeContext.id) : undefined
  );
  const contextIcon = $derived(
    $activeContext
      ? resolveResourceIcon($activeContext.resource as Resource)
      : undefined
  );
  /**
   * Record name as the shell's tabs show it (label, else first text line, else
   * "Untitled"), or the resource type until the record resolves.
   */
  const contextName = $derived.by(() => {
    const record = contextRecord ? $contextRecord?.resource : undefined;
    if (record) return resolvePlainResourceLabel(record);
    return $activeContext
      ? `This ${$activeContext.resource.toLowerCase()}`
      : "";
  });
  const contextTitle = $derived(
    $activeContext
      ? `${properCase($activeContext.resource)}: ${contextName}`
      : ""
  );
  const isContextShown = $derived(
    (!!$activeContext || !!$activeMenu) &&
      !isContextDismissed &&
      scope === "all" &&
      !isPerformingSearchAction &&
      !mode
  );
  const defaultPlaceholder = $derived(
    scope === "search"
      ? "Start typing to search"
      : mode === "note"
        ? "Write a note"
        : mode === "commands"
          ? "Search for a command"
          : "Search anything, run a command or ask Rhombus"
  );
  /** Runs before the note effect, so a bar opened with a command shows it before a kept note. */
  let appliedCommand: string | undefined;
  $effect(() => {
    if (
      !command ||
      commandType !== ActionType.SEARCH_CMD ||
      appliedCommand === command
    ) {
      return;
    }
    const action = requireCommandHost().resolveAction(command);
    if (!action) return;
    appliedCommand = command;
    onSearchAction({ detail: action });
  });
  $effect(() => {
    if (mode || isPerformingSearchAction || scope !== "all") return;
    if (canCaptureNote && noteDraft?.text.trim()) {
      mode = "note";
      query = "";
      return;
    }
    const note = canCaptureNote && !isComposing ? resolveNotePrefix(value) : undefined;
    if (note !== undefined) {
      mode = "note";
      noteDraft = { text: note, saving: false };
      query = "";
      return;
    }
    const commandQuery = resolveCommandsPrefix(value);
    if (commandQuery === undefined) return;
    mode = "commands";
    query = commandQuery;
  });
  /** Search can reopen this same bar and use its text once the write settles. */
  $effect(() => {
    if (mode !== "note") return;
    if (!noteDraft || (scope === "search" && !isSavingNote)) {
      query = noteDraft?.text ?? "";
      mode = undefined;
    }
  });
  let placeholder = $state("");
  $effect(() => {
    if (!isPerformingSearchAction) {
      placeholder = defaultPlaceholder;
    }
  });
  const thisBar = { clear: resetContext, close, isNoteMode: () => mode === "note" && !!value.trim() };
  onMount(() => {
    mountedBar = thisBar;
    inputRef?.focus();
    return modalEvent.subscribe(({ path, isShow }) => {
      if (mountedBar === thisBar && path === Action.CMD && !isShow &&
          mode === "note" && !isSavingNote) {
        noteDraft = undefined;
      }
    });
  });
  onDestroy(() => {
    isDestroyed = true;
    if (mountedBar === thisBar) mountedBar = undefined;
  });
  function handleKeyDown(event: KeyboardEvent) {
    if (isComposing || event.isComposing || event.keyCode === 229) {
      if (mode === "note" && event.key === KeyboardKey.ESCAPE) {
        event.stopPropagation();
      }
      return;
    }
    if (event.key !== "Backspace" || !event.repeat) hasBackspaceLeftCommand = false;
    if (mode === "note" && hasBackspaceLeftCommand) return event.preventDefault();
    if (mode === "note" && event.key === " ") {
      event.stopPropagation();
      return;
    }
    if (mode === "note" && event.key === "Escape") {
      const front = resolveModalOnFront();
      if (front && front.id !== Action.CMD) return;
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Backspace" && value === "") {
      if (mode) {
        event.preventDefault();
        if (!isSavingNote) {
          if (mode === "note") noteDraft = undefined;
          mode = undefined;
        }
        return;
      }
      if (isContextShown) {
        event.preventDefault();
        isContextDismissed = true;
        return;
      }
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      resultsRef?.moveSelection(event.key === "ArrowDown" ? "down" : "up");
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (mode === "note") void submitNote();
      else resultsRef?.select(event);
      return;
    }
    if (event.key === "Backspace" && !$view.isConstrainedWidth) {
      if (value == "" && isPerformingSearchAction) {
        event.preventDefault();
        hasBackspaceLeftCommand = true;
        resetContext();
      } else if (value == "") close();
    }
  }

  function setValue(next: string) {
    if (mode === "note" && noteDraft) noteDraft.text = next;
    else query = next;
  }

  /** Preserves the first clipboard line before the text input strips line breaks. */
  function handlePaste(event: ClipboardEvent & { currentTarget: HTMLInputElement }) {
    if (isSavingNote || isComposing || !canCaptureNote || mode === "commands") return;
    const text = event.clipboardData?.getData("text/plain");
    if (!text) return;
    const lineBreak = text.search(/[\r\n]/);
    if (lineBreak === -1) return;
    const input = event.currentTarget;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    const firstLine = text.slice(0, lineBreak);
    const pastedValue = input.value.slice(0, start) + text + input.value.slice(end);
    if (mode !== "note" && !pastedValue.startsWith(SUPER_BAR_NOTE_PREFIX)) return;
    event.preventDefault();
    input.setRangeText(firstLine, start, end, "end");
    setValue(input.value);
  }

  /** Keeps the draft available on failure and leaves navigation to the toast action. */
  async function submitNote() {
    const draft = noteDraft;
    const label = draft?.text.trim();
    if (!draft || !label || draft.saving) return;
    draft.saving = true;
    let id: Awaited<ReturnType<typeof saveQuickNote>>;
    try {
      id = await saveQuickNote(label);
    } catch {
      if (noteDraft === draft) toasts.error("Could not save the note. Try again.");
      return;
    } finally {
      draft.saving = false;
    }
    if (noteDraft !== draft) return;
    noteDraft = undefined;
    if (!isDestroyed && mode === "note" && scope !== "search") close();
    toasts.trigger({
      id,
      type: AlertType.SUCCESS,
      message: "Note saved",
      actionText: "Open",
      callback: () => openSavedNote(id)
    });
  }

  /**
   * Opens a saved note from its toast. The bar on screen closes first, so it does
   * not cover the note; one that holds a new note draft stays.
   */
  function openSavedNote(id: string) {
    if (mountedBar && !mountedBar.isNoteMode()) mountedBar.close();
    navigation.openResource(id, AccessMode.PAGE);
  }

  function resetContext() {
    query = "";
    mode = undefined;
    isPerformingSearchAction = false;
    placeholder = defaultPlaceholder;
  }

  function isSearchActionEvent(
    actionOrEvent: IAction | { detail?: IAction }
  ): actionOrEvent is { detail?: IAction } {
    return "detail" in actionOrEvent;
  }

  function resolveSearchActionPayload(
    actionOrEvent: IAction | { detail?: IAction }
  ): IAction | null {
    if (isSearchActionEvent(actionOrEvent)) {
      return actionOrEvent.detail ?? null;
    }
    return actionOrEvent;
  }

  function onSearchAction(actionOrEvent: IAction | { detail?: IAction }) {
    const nextSearchAction = resolveSearchActionPayload(actionOrEvent);
    if (!nextSearchAction) return;
    query = "";
    searchAction = nextSearchAction;
    mode = undefined;
    isPerformingSearchAction = true;
    placeholder =
      typeof nextSearchAction.searchActionParams?.placeholder === "function"
        ? nextSearchAction.searchActionParams.placeholder(componentParams)
        : (nextSearchAction.searchActionParams?.placeholder ??
          "select an item");
  }
  /** Closes the bar and drops the draft, unless a pending write may still need it for a retry. */
  function close() {
    if (isSavingNote) return;
    query = "";
    if (mode === "note") {
      noteDraft = undefined;
      mode = undefined;
    }
    modalEvent.hide(Action.CMD);
  }

  /**
   * Stops the modal's own Escape and backdrop dismissal while a note is being
   * written. Runs in the capture phase, before the modal's listeners.
   */
  function blockDismissalWhileSaving(event: KeyboardEvent | MouseEvent) {
    if (!isSavingNote) return;
    const isDismissal =
      event instanceof KeyboardEvent
        ? event.key === KeyboardKey.ESCAPE && resolveModalOnFront()?.id === Action.CMD
        : event.target instanceof Element && event.target.id === Action.CMD;
    if (!isDismissal) return;
    event.preventDefault();
    event.stopPropagation();
  }

  function resolveSearchAction() {
    return searchAction as IAction;
  }

  function resolveSearchActionLabel() {
    return (
      componentParams?.label ??
      searchAction?.cmdLabel ??
      searchAction?.label ??
      ""
    );
  }
  /**
   * Focuses or blurs the super bar input with the super bar shortcut or Space,
   * and blurs it on Escape.
   */
  const shortcutListener = (event: KeyboardEvent) => {
    const { shortcut, modifiers } = keyboardShortcuts.resolveShortcut(event);
    if (!shortcut && event?.key === KeyboardKey.ESCAPE && isFocusing) {
      inputRef?.blur();
      isFocusing = false;
      return;
    }
    if (
      (shortcut && shortcut.action === Action.CMD) ||
      (!shortcut && modifiers.length === 0 && event.code === KeyboardKey.SPACE)
    ) {
      event.preventDefault();
      if (!isFocusing) inputRef?.focus();
      else {
        inputRef?.blur();
        isFocusing = false;
      }
    }
  };
</script>

{#snippet contextDismissButton()}
  <UnstyledButton
    type="button"
    class="flex items-center justify-center w-5 h-5 shrink-0 rounded hover:bg-bgs3"
    aria-label="Remove context"
    title="Remove context"
    onclick={() => {
      isContextDismissed = true;
      inputRef?.focus();
    }}
  >
    <Icon icon="cross" size={Size.xs} />
  </UnstyledButton>
{/snippet}

<div
  class={cn(
    "flex flex-col cw:w-full cw:min-w-full w-[50rem] max-w-full overflow-auto",
    "cw:h-full h-[30rem]"
  )}
>
  {#if isPerformingSearchAction && searchAction}
    <div
      class="h-fit min-h-fit flex gap-2 justify-between items-center cw:w-full cw:max-w-full w-fit max-w-60 cw:ml-0 ml-2 mt-2 bg-bgs2 cw:px-3 cw:py-2 pr-1 pl-3 cw:rounded-none rounded-md truncate"
      in:fly={{ y: -10, easing: quadInOut, duration: 250 }}
    >
      <span class="truncate">
        {@html renderMdAsHtml(resolveSearchActionLabel())}
      </span>
      {#if $view.isConstrainedWidth}
        <Button icon="cross" tooltip="Close" onclick={close} />
      {:else}
        <Button
          icon="backspace"
          tooltip="Clear"
          onclick={() => {
            setValue("");
            resetContext();
          }}
        />
      {/if}
    </div>
  {/if}
  <div
    class={cn(
      "flex mo:flex-col w-full bg-bgs1 justify-between items-center mo:rounded-none rounded-t-md"
    )}
  >
    {#if mode}
      <span
        class="flex items-center gap-1 shrink-0 ml-4 -mr-2 px-2 py-1 rounded-md bg-bgs2 text-b3 text-fgs2"
        data-testid="super-bar-mode-chip"
      >
        <Icon icon={mode === "note" ? resolveResourceIcon(Resource.node) : "command"} size={Size.xs} />
        {mode === "note" ? "Note" : "Commands"}
      </span>
    {:else if isContextShown && $activeContext}
      <span
        class="flex items-center gap-1 shrink-0 ml-4 -mr-2 pl-2 pr-1 py-1 rounded-md bg-bgs2 text-b3 text-fgs2"
        data-testid="super-bar-context-pill"
        title={contextTitle}
      >
        {#if contextIcon}
          <Icon icon={contextIcon} size={Size.xs} />
        {/if}
        <span class="truncate max-w-48" data-testid="super-bar-context-name"
          >{contextName}</span
        >
        {@render contextDismissButton()}
      </span>
    {/if}
    <span class="sr-only" role="status"
      >{mode === "note" ? "Note mode. Press Enter to save." : ""}</span
    >
    <UnstyledTextInput
      data-testid="command-bar-input"
      bind:element={inputRef}
      bind:value={() => value, setValue}
      readonly={isSavingNote}
      onkeydown={handleKeyDown}
      onpaste={handlePaste}
      oncompositionstart={() => {
        isComposing = true;
      }}
      oncompositionend={() => {
        isComposing = false;
      }}
      onfocus={() => {
        isFocusing = true;
      }}
      class="h-[3.6rem] mo:h-20 mo:w-full bg-transparent px-4 grow focus:border-none focus:outline-none text-h5 transition-all duration-300"
      {placeholder}
    />
    {#if !$view.isConstrainedWidth && $context.embed !== Embed.HANDSET}
      <div class="mr-4">
        <div
          class="px-2 flex justify-center items-center gap-2 rounded-md py-1 text-b3 text-fgs3 min-w-fit w-fit bg-bgs2"
        >
          {#if mode === "note"}
            {#if isSavingNote}Saving...{:else}Press <b>Enter</b> to save{/if}
          {:else if value && !isPerformingSearchAction && selectedKind === "result"}
            <b>Enter</b> to open,
            <b>{$context.os === OperatingSystem.MACOS ? "Cmd" : "Ctrl"} Enter</b
            > to open beside
          {:else if value}
            Press <b>Enter</b> to run
          {:else}
            Super bar
          {/if}
        </div>
      </div>
    {/if}
  </div>
  <div class="flex-grow">
    {#if isPerformingSearchAction}
      <!-- {#if value && value !== ""} -->
      <SearchActionResults
        search={value}
        {componentParams}
        bind:this={resultsRef}
        action={resolveSearchAction()}
        onClose={close}
      />
      <!-- {:else}
        <EmptyStatusView size={Size.sm} subText="start typing to search..." />
      {/if} -->
    {:else if mode !== "note"}
      <CmdResults
        search={value}
        {scope}
        {isContextShown}
        menuDismissButton={$activeContext ? undefined : contextDismissButton}
        hasContextRecord={Boolean(
          $contextRecord?.resource && !isTrashedResource($contextRecord.resource)
        )}
        isCommandsOnly={mode === "commands"}
        bind:this={resultsRef}
        bind:selectedKind
        {onSearchAction}
        onClose={close}
      />
    {/if}
  </div>
  {#if $view.display === Display.MO || $context.embed === Embed.HANDSET}
    <div class="flex w-full justify-center py-2 pb-8">
      <Button label="Close" style={ButtonStyle.PLAIN} onclick={close} />
    </div>
  {:else}
    <div
      class={cn(
        "flex w-full h-8 min-h-[2rem] bg-bgs2 justify-between items-center text-b3 text-fgs3 px-4 rounded-b-md"
      )}
    >
      <span class="inline-flex items-center gap-1">
        Use <ShortcutText
          shortcut={{
            key: ">"
          }}
          parentBgIndex={2}
          isAlwaysShown={true}
        /> for commands{#if canCaptureNote}, <ShortcutText
            shortcut={{ key: SUPER_BAR_NOTE_PREFIX }}
            parentBgIndex={2}
            isAlwaysShown={true}
          /> for quick note{/if}
      </span>
      <span class="inline-flex items-center gap-1">
        Press
        <ShortcutText
          shortcut={Action.CLOSE}
          parentBgIndex={2}
          isAlwaysShown={true}
        />
        to close
      </span>
      <!-- <ShortcutText
        shortcut={Action.CMD}
        parentBgIndex={2}
        isAlwaysShown={true}
      /> -->
    </div>
  {/if}
</div>

<KeyboardToolbar class="bg-bgs2 h-14 px-4 flex items-center justify-between">
  <div class="flex items-center justify-center gap-2">
    <!-- left actions -->
  </div>
  <div class="flex items-center justify-center gap-2">
    <Button
      icon="cross"
      label="clear"
      parentBgIndex={2}
      size={Size.sm}
      style={ButtonStyle.DEFAULT}
      isPreventMinWidth={true}
      isDisabled={isSavingNote}
      onclick={() => {
        setValue("");
      }}
      onmousedown={(e) => e.preventDefault()}
    />
    <Button
      icon="ph:caret-line-down-light"
      label="cancel"
      parentBgIndex={2}
      size={Size.sm}
      style={ButtonStyle.DEFAULT}
      isPreventMinWidth={true}
      onclick={close}
    />
  </div>
</KeyboardToolbar>

<svelte:window
  onkeydown={shortcutListener}
  onkeydowncapture={blockDismissalWhileSaving}
  onclickcapture={blockDismissalWhileSaving}
/>
