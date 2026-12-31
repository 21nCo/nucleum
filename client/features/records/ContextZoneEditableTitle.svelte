<script lang="ts" module>
  import type { Readable } from "svelte/store";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";

  /**
   * Active resource store a context zone title renames: its label and edit
   * mode, with the mutations that save the label and leave edit mode.
   */
  export type EditableTitleStore = Readable<{
    label?: string;
    isInEditMode?: boolean;
  }> & {
    id: IRecordId;
    modify(value: { label: string }): Promise<unknown>;
    holdLabel?(label: string | undefined): void;
    modifyChecked?(value: { label: string }): Promise<unknown>;
    toggleEditMode(value: boolean): unknown;
  };
</script>

<script lang="ts">
  import { RefusedSaveError, ReportedSaveError } from "@nucleum/features/records/reported-save-error";
  import { onMount, tick, untrack, type Snippet } from "svelte";
  import { get } from "svelte/store";
  import { cn } from "@21n/ui/environment/presentation";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { getTitleDensity } from "@nucleum/shell/topNav/contextZone/title-density";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import { registerEditModeFinisher } from "@nucleum/shared-state/resources/edit-mode-finish";
  import { resolveTitleSaveQueue } from "@nucleum/features/records/title-save-queue";
  import { captureCopyEditOwner, registerCopyEdit, trackCopyEdit } from "@nucleum/features/records/resource.actions";
  import { registerTitleRenamer } from "@nucleum/features/records/title-rename";
  import { datafnRuntime } from "@nucleum/datafn/runtime-lifecycle";
  import {
    forgetRefusedEdits,
    HELD_SAVE_DELAY_MS,
    isHoldingSaves,
    verifyHeldSaveAccount
  } from "@nucleum/features/memory/node/held-note-saves";

  let {
    store,
    label,
    placeholder,
    inputLabel,
    renameLabel,
    testId,
    leading = undefined,
    trailing = undefined,
    class: className = undefined,
    isSaveShown = true,
    isReadOnly = false
  }: {
    store: EditableTitleStore;
    /** Title shown while not editing. */
    label: string;
    placeholder: string;
    /** Accessible name of the title input. */
    inputLabel: string;
    /** Tooltip of the title button that starts renaming. */
    renameLabel: string;
    /** Test id of the title button; the input appends `-input`. */
    testId: string;
    /** Shown before the title, such as the resource's identity slot. */
    leading?: Snippet;
    /** Shown after the title while not renaming, such as the star. */
    trailing?: Snippet;
    /** Extra classes of the title button. */
    class?: string;
    /**
     * Shows save and cancel in the field, for a title with no Done control
     * of its own elsewhere, such as a space's or a collection's.
     */
    isSaveShown?: boolean;
    /** Shows the title without renaming, such as for a locked note. */
    isReadOnly?: boolean;
  } = $props();

  let draft = $state("");
  let inputRef = $state<TextInput | undefined>(undefined);
  let isCancelled = false;
  let isDirty = false;
  let assertDraftOwner = captureCopyEditOwner(() => store.id);
  let pendingSave: Promise<unknown> | undefined;
  let typingTimer: ReturnType<typeof setTimeout> | undefined;
  let initialLabel = "";
  let hasAutoSaved = false;
  let draftRevision: number | undefined;
  let isPageVisible = $state(true);
  /** A refused title the draft holds again: it counts as not yet sent, also when the title shown is the same. */
  let returnedTitle: string | undefined;

  /** Set when the title renders in the top bar: full height, or the compact second row. */
  const density = getTitleDensity();
  const queue = untrack(() => resolveTitleSaveQueue(String(store.id)));
  const { refusedTitle } = queue;
  const isEditing = $derived($store.isInEditMode);

  $effect(() => {
    queue.endSession();
    if (!isEditing) return void (returnedTitle = undefined);
    untrack(() => {
      draft = initialLabel = $store.label ?? "";
      isCancelled = false;
      isDirty = false;
      hasAutoSaved = false;
      draftRevision = undefined;
      if (returnedTitle === undefined) void tick().then(() => inputRef?.select());
      else holdReturnedTitle(returnedTitle);
    });
  });

  /** Gives a title that was turned down for good back to its account, without taking the focus. */
  $effect(() => {
    const title = $refusedTitle;
    if (title === undefined || isReadOnly || !isPageVisible ||
      $datafnRuntime?.namespace !== queue.owner) return;
    let isOutdated = false;
    void verifyHeldSaveAccount(queue.owner).then((canShow) => {
      if (isOutdated || !canShow) return;
      refusedTitle.set(undefined);
      if ($store.isInEditMode && isDirty && draft.trim() !== title) return;
      returnedTitle = title;
      if ($store.isInEditMode) holdReturnedTitle(title);
      else store.toggleEditMode(true);
    });
    return () => (isOutdated = true);
  });

  function holdReturnedTitle(title: string) {
    assertDraftOwner = captureCopyEditOwner(() => store.id);
    draft = title;
    isDirty = true;
    draftRevision = queue.heldEditRevision;
  }

  const noSave: Promise<unknown> = Promise.resolve();
  let pendingLabel: string | undefined;

  /**
   * Submits the draft when it is a new title: not cancelled, edited, and
   * different from the latest submitted or stored title.
   */
  function submitDraft() {
    clearTimeout(typingTimer);
    if (!$store.isInEditMode || !hasUnsubmittedDraft()) return;
    const next = draft.trim();
    if (isHoldingSaves()) hasAutoSaved = true;
    const { save, sequence } = submitLabel(next);
    pendingSave = save;
    pendingLabel = next;
    save
      .then(() => {
        if (queue.isLatest(sequence) && draft.trim() === next) isDirty = false;
      }, reportSaveFailure)
      .finally(() => {
        if (pendingSave === save) pendingSave = undefined;
      });
  }

  /**
   * The save this editor has to see succeed before it closes, with its title:
   * its own latest save, or else the queued save of the latest submitted
   * title, which an editor it replaced may have started.
   */
  function resolveExitSave() {
    if (pendingSave) return { save: pendingSave, label: pendingLabel };
    const inherited = queue.resolveLatestSave();
    return inherited
      ? { save: inherited, label: resolveLatestLabel() }
      : { save: noSave, label: undefined };
  }

  /** Submits a new title and returns the save the editor waits for. */
  function saveLabel() {
    submitDraft();
    return resolveExitSave().save;
  }

  let fieldRef = $state<HTMLDivElement | undefined>(undefined);
  /** Set while focus is on the field's own Save or Cancel, not its input. */
  let isFocusOnFieldControl = false;

  function onFieldFocusIn(event: FocusEvent) {
    isFocusOnFieldControl = !(event.target instanceof HTMLInputElement);
  }

  /**
   * Leaving the input for the field's own Save or Cancel keeps the draft, so
   * Cancel can still discard it; leaving the field altogether saves it.
   */
  function onInputBlur() {
    if (isFocusOnFieldControl) return;
    saveLabel().catch(() => undefined);
  }

  function onFieldFocusOut(event: FocusEvent) {
    if (event.target instanceof HTMLInputElement) return;
    const next = event.relatedTarget;
    if (next instanceof Node && fieldRef?.contains(next)) return;
    isFocusOnFieldControl = false;
    saveLabel().catch(() => undefined);
  }

  function submitLabel(next: string) {
    returnedTitle = undefined;
    const revision = draftRevision;
    const original = store;
    const assertOwner = assertDraftOwner;
    const result = queue.submit(next, (label) => {
      if (revision !== undefined && revision !== queue.heldEditRevision)
        return noSave;
      assertOwner();
      return original.modifyChecked?.({ label }) ?? original.modify({ label });
    });
    trackCopyEdit(original.id, result.save);
    return result;
  }

  function hasUnsubmittedDraft() {
    return !isCancelled && isDirty && isDraftCurrent() &&
      (draft.trim() === returnedTitle || draft.trim() !== resolveLatestLabel());
  }

  function isDraftCurrent() {
    return draftRevision === undefined || draftRevision === queue.heldEditRevision;
  }

  function resolveLatestLabel() {
    return queue.resolveLatestLabel(get(store).label ?? "");
  }

  /**
   * Leaves edit mode through one path for a clean, an unchanged or a changed
   * draft: it submits a new title, then waits for the save that decides the
   * title, the editor's own or one it inherited, and closes only once that
   * save succeeds while the editing session is still current. A newer save
   * started meanwhile is awaited too. When the save fails, the editor stays
   * open with the failed title as an edited draft, so confirming again
   * retries it. A finish outlived by its session, cancelled, closed, reopened
   * or replaced, stops without saving or closing the new one.
   */
  async function finish() {
    const session = queue.session;
    for (;;) {
      submitDraft();
      const { save, label } = resolveExitSave();
      try {
        await save;
      } catch (error) {
        if (session === queue.session) keepFailedTitle(label, !(error instanceof RefusedSaveError));
        return false;
      }
      if (session !== queue.session) return false;
      submitDraft();
      if (resolveExitSave().save === save) break;
    }
    store.toggleEditMode(false);
    return true;
  }

  function keepFailedTitle(label: string | undefined, isFocused: boolean) {
    if (!isDirty && label !== undefined) draft = label;
    isDirty = true;
    if (isFocused) inputRef?.focus();
  }

  onMount(() => {
    const unregister = registerEditModeFinisher(store.id.toString(), finish);
    const unregisterCopyEdit = registerCopyEdit(store.id, saveLabel);
    return () => {
      queue.endSession();
      unregister();
      unregisterCopyEdit();
    };
  });

  /** Opens the title for the menu's Rename, or returns to it when open. */
  function startRename() {
    if ($store.isInEditMode) void inputRef?.select();
    else store.toggleEditMode(true);
  }

  $effect(() => {
    if (isReadOnly) return;
    return registerTitleRenamer(store.id, startRename);
  });

  function reportSaveFailure(error: unknown) {
    logger.error({ at: "ContextZoneEditableTitle.save", error });
    if (error instanceof ReportedSaveError) return;
    toasts.error("Could not save the title");
  }

  function saveOnRemoval(_field: HTMLElement) {
    return {
      destroy() {
        clearTimeout(typingTimer);
        if (hasUnsubmittedDraft()) submitLabel(draft.trim()).save.catch(reportSaveFailure);
      }
    };
  }

  /** Without offline storage, sends or asks about a draft that never lost focus. */
  function onPageLeave(event: Event) {
    if (event.type === "visibilitychange") isPageVisible = !document.hidden;
    if (isCancelled || !isEditing || !isHoldingSaves()) return;
    if (event.type === "beforeunload") {
      if (pendingSave || hasUnsubmittedDraft()) event.preventDefault();
    } else if (document.hidden) saveLabel().catch(() => undefined);
  }

  /** Starts a trailing save while typing without offline storage. */
  function onInput() {
    assertDraftOwner = captureCopyEditOwner(() => store.id);
    isDirty = true;
    if (!store.holdLabel || !isHoldingSaves()) return;
    draftRevision = queue.heldEditRevision;
    clearTimeout(typingTimer);
    typingTimer = setTimeout(submitDraft, HELD_SAVE_DELAY_MS);
  }

  function cancel() {
    clearTimeout(typingTimer);
    isCancelled = true;
    if (draftRevision !== undefined && isDraftCurrent() && queue.owner !== undefined) {
      try {
        assertDraftOwner();
        forgetRefusedEdits(String(store.id), ["label"]);
      } catch (error) {
        logger.error({ at: "ContextZoneEditableTitle.cancel", error });
      }
    }
    if (hasAutoSaved && isDraftCurrent() && initialLabel !== resolveLatestLabel())
      submitLabel(initialLabel).save.catch(reportSaveFailure);
    queue.endSession();
    store.toggleEditMode(false);
  }

  function onKeydown(detail: KeyboardEvent) {
    const event = detail;
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      void finish();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }
</script>

<svelte:window onbeforeunload={onPageLeave} />
<svelte:document onvisibilitychange={onPageLeave} />

{@render leading?.()}
{#if isReadOnly}
  <span
    class={cn("min-w-0 truncate px-1 text-fgs1", className)}
    data-testid={testId}>{label}</span
  >
  {@render trailing?.()}
{:else if $store.isInEditMode}
  <div
    class="contents"
    bind:this={fieldRef}
    use:saveOnRemoval
    onfocusin={onFieldFocusIn}
    onfocusout={onFieldFocusOut}
  >
    <TextInput
      width="w-72"
      bind:this={inputRef}
      bind:value={draft}
      fieldSize={density?.() === "compact" ? Size.xs : Size.sm}
      isBoxed={density?.() === "bar"}
      {placeholder}
      ariaLabel={inputLabel}
      testId={`${testId}-input`}
      isShowSaveControl={isSaveShown}
      isPreventKeyboardToolbar={true}
      {onInput}
      onKeydown={(event) => onKeydown(event.detail as unknown as KeyboardEvent)}
      onBlur={onInputBlur}
      onSave={() => void finish()}
      onCancel={cancel}
    />
  </div>
{:else}
  <Button
    style={ButtonStyle.GHOST}
    size={density?.() === "compact" ? Size.xs : Size.sm}
    isBoxed={density?.() === "bar"}
    tooltip={renameLabel}
    ariaLabel={`${renameLabel}: ${label}`}
    testId={testId}
    class={cn("min-w-0", className)}
    onclick={() => store.toggleEditMode(true)}
  >
    <span class="truncate">{label}</span>
  </Button>
  {@render trailing?.()}
{/if}
