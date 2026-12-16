<script lang="ts">
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import { onMount } from "svelte";
  import { ActionType } from "@nucleum/client/config/action.type";
  import type { IAction } from "@nucleum/shared-state/commands/action.type";
  import SearchActionResults from "@nucleum/surfaces/commandBar/SearchActionResults.svelte";
  import CmdResults from "@nucleum/surfaces/commandBar/CmdResults.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import modalEvent from "@nucleum/shell/overlays/modal.store";
  import { Action } from "@nucleum/client/config/action.enum";
  import { cn } from "@21n/ui/environment/presentation";

  import view from "@21n/ui/environment/view.store";
  import { Display } from "@21n/ui/elements/display.enum";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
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
    type SuperBarEntry,
    type SuperBarScope
  } from "@nucleum/surfaces/commandBar/super-bar";
  import { contextActions } from "@nucleum/shell/topNav/contextZone/context-actions";
  import { properCase } from "@21n/shared-utils/text.utils";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import {
    isTrashedResource,
    resolveResourceIcon
  } from "@nucleum/datafn/resource.utils";
  import type { Resource } from "@nucleum/datafn/resource.enum";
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
  let value = $state("");
  let inputRef = $state<HTMLInputElement | undefined>();
  let resultsRef = $state<any>();
  let isPerformingSearchAction = $state(false);
  let searchAction = $state<IAction | null>(null);
  let isFocusing = $state(false);
  let selectedKind = $state<SuperBarEntry["kind"] | undefined>(undefined);
  let isContextDismissed = $state(false);
  let isCommandsMode = $state(false);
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
      !isCommandsMode
  );
  const defaultPlaceholder = $derived(
    scope === "search"
      ? "Start typing to search"
      : isCommandsMode
        ? "Search for a command"
        : "Search anything, run a command or ask Rhombus"
  );
  $effect(() => {
    if (isCommandsMode || isPerformingSearchAction || scope !== "all") return;
    const rest = resolveCommandsPrefix(value);
    if (rest === undefined) return;
    isCommandsMode = true;
    value = rest;
  });
  let placeholder = $state("");
  $effect(() => {
    if (!isPerformingSearchAction) {
      placeholder = defaultPlaceholder;
    }
  });
  onMount(() => {
    inputRef?.focus();
  });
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
  function handleKeyDown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Backspace" && value === "") {
      if (isCommandsMode) {
        event.preventDefault();
        isCommandsMode = false;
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
      resultsRef?.select(event);
      return;
    }
    if (event.key === "Backspace" && !$view.isConstrainedWidth) {
      if (value == "" && isPerformingSearchAction) {
        resetContext();
      } else if (value == "") close();
    }
  }

  function resetContext() {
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
    value = "";
    searchAction = nextSearchAction;
    isCommandsMode = false;
    isPerformingSearchAction = true;
    placeholder =
      typeof nextSearchAction.searchActionParams?.placeholder === "function"
        ? nextSearchAction.searchActionParams.placeholder(componentParams)
        : (nextSearchAction.searchActionParams?.placeholder ??
          "select an item");
  }
  function close() {
    value = "";
    modalEvent.hide(Action.CMD);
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
  <button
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
  </button>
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
            value = "";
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
    {#if isCommandsMode}
      <span
        class="flex items-center gap-1 shrink-0 ml-4 -mr-2 px-2 py-1 rounded-md bg-bgs2 text-b3 text-fgs2"
        data-testid="super-bar-mode-chip"
      >
        <Icon icon="command" size={Size.xs} />
        Commands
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
    <input
      data-testid="command-bar-input"
      bind:this={inputRef}
      type="text"
      bind:value
      onkeydown={handleKeyDown}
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
          {#if value && !isPerformingSearchAction && selectedKind === "result"}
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
    {:else}
      <CmdResults
        search={value}
        {scope}
        {isContextShown}
        menuDismissButton={$activeContext ? undefined : contextDismissButton}
        hasContextRecord={Boolean(
          $contextRecord?.resource && !isTrashedResource($contextRecord.resource)
        )}
        isCommandsOnly={isCommandsMode}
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
        /> for commands, <ShortcutText
          shortcut={{
            key: "`"
          }}
          parentBgIndex={2}
          isAlwaysShown={true}
        /> for quick note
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
      onclick={() => {
        value = "";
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

<svelte:window onkeydown={shortcutListener} />
