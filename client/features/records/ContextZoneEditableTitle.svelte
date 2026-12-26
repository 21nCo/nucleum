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
    /** Title from before the rename, which cancelling a taken over draft restores. */
    labelBeforeEdit?: string;
    /** Title typed in a body field and not saved yet. */
    titleDraft?: string;
  }> & {
    id: IRecordId;
    modify(value: { label: string }): Promise<unknown>;
    toggleEditMode(value: boolean): unknown;
    /** Title typed in a body field this title replaces, not saved yet. */
    takeTitleDraft?(): string | undefined;
    /** Hands a title taken over from a body field back to it. */
    keepTitleDraft?(draft: string): void;
    /**
     * Saves a title without rolling back a newer editor. With
     * `isFieldClosed`, a failed save opens the editor again with the title.
     */
    saveTitle?(label: string, isFieldClosed?: boolean): Promise<unknown>;
  };
</script>

<script lang="ts">
  import { ReportedSaveError } from "@nucleum/features/records/reported-save-error";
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
  import { registerTitleRenamer } from "@nucleum/features/records/title-rename";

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
  /** Title Cancel restores, set only when this editor took over a typed one. */
  let originalLabel: string | undefined;
  let pendingSave: Promise<unknown> | undefined;
  /** Position of the last title save when the title was last set here. */
  let latestSequenceHere = 0;

  /** Set when the title renders in the top bar: full height, or the compact second row. */
  const density = getTitleDensity();
  const queue = resolveTitleSaveQueue(untrack(() => store.id.toString()));
  const isEditing = $derived($store.isInEditMode);

  $effect(() => {
    queue.endSession();
    if (!isEditing) return;
    untrack(() => {
      const typed = store.takeTitleDraft?.();
      draft = typed ?? resolveLatestLabel() ?? $store.label ?? "";
      isCancelled = false;
      latestSequenceHere = queue.latestSequence;
      isDirty = typed !== undefined;
      originalLabel = isDirty ? $store.labelBeforeEdit : undefined;
      retryFailedRestore();
      void tick().then(() => inputRef?.select());
    });
  });

  /** Drops a taken over title once a newer one is typed in the note itself. */
  $effect(() => {
    const replacedBy = $store.labelBeforeEdit;
    if (!isEditing || originalLabel === undefined || replacedBy === originalLabel)
      return;
    originalLabel = undefined;
    isDirty = false;
    draft = replacedBy ?? "";
  });

  /**
   * When a restore still running as this editor opened fails, makes its title
   * this editor's own, so Enter and Cancel send it again. A title typed in a
   * body field meanwhile stays there.
   */
  function retryFailedRestore() {
    const session = queue.session;
    const restored = resolveLatestLabel();
    queue.resolveLatestSave()?.catch(() => {
      if (session !== queue.session) return;
      const failed = get(store).titleDraft;
      if (failed === undefined || failed !== restored) return;
      store.takeTitleDraft?.();
      if (!isDirty) draft = failed;
      isDirty = true;
      originalLabel = $store.labelBeforeEdit;
    });
  }

  const noSave: Promise<unknown> = Promise.resolve();
  let pendingLabel: string | undefined;

  /**
   * Submits the draft when it is a new title: not cancelled, edited, and
   * different from the latest submitted or stored title.
   */
  function submitDraft() {
    if (isCancelled || !isDirty || !$store.isInEditMode) return;
    const next = draft.trim();
    if (next === resolveLatestLabel()) return;
    const { save, sequence } = submitLabel(next);
    pendingSave = save;
    latestSequenceHere = sequence;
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

  /**
   * Queues a save of `next`. A title taken over from a body field is saved
   * without rolling back what is typed there once it is handed back.
   */
  function submitLabel(next: string) {
    const isTakenOver = originalLabel !== undefined;
    return queue.submit(next, (label) =>
      isTakenOver && store.saveTitle
        ? store.saveTitle(label)
        : store.modify({ label })
    );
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
      } catch {
        if (session === queue.session) keepFailedTitle(label);
        return false;
      }
      if (session !== queue.session) return false;
      submitDraft();
      if (resolveExitSave().save === save) break;
    }
    store.toggleEditMode(false);
    return true;
  }

  function keepFailedTitle(label: string | undefined) {
    if (!isDirty && label !== undefined) draft = label;
    isDirty = true;
    inputRef?.focus();
  }

  onMount(() => {
    const unregister = registerEditModeFinisher(store.id.toString(), finish);
    return () => {
      queue.endSession();
      unregister();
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

  /** Marks the title as typed here, in place of one typed in a body field. */
  function onInput() {
    isDirty = true;
    latestSequenceHere = queue.latestSequence;
    if (store.takeTitleDraft?.() !== undefined)
      originalLabel = $store.labelBeforeEdit;
  }

  /** Whether another field has a title typed or saved after this one. */
  function isReplacedElsewhere() {
    return (
      get(store)?.titleDraft !== undefined ||
      !queue.isLatest(latestSequenceHere)
    );
  }

  function saveOnRemoval(_field: HTMLElement) {
    return {
      destroy() {
        if (isCancelled || isReplacedElsewhere()) return;
        const next = draft.trim();
        if (originalLabel !== undefined && get(store)?.isInEditMode)
          store.keepTitleDraft?.(next);
        if (!isDirty) return;
        if (next === resolveLatestLabel()) return;
        submitLabel(next).save.catch(reportSaveFailure);
      }
    };
  }

  /** Restores the title from before a rename taken over from a body field. */
  function restoreOriginalLabel() {
    if (originalLabel === undefined || originalLabel === resolveLatestLabel())
      return;
    queue
      .submit(originalLabel, (label) =>
        store.saveTitle
          ? store.saveTitle(label, true)
          : store.modify({ label })
      )
      .save.catch(reportSaveFailure);
  }

  function cancel() {
    isCancelled = true;
    queue.endSession();
    if (store.takeTitleDraft?.() !== undefined)
      originalLabel = $store.labelBeforeEdit;
    restoreOriginalLabel();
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
