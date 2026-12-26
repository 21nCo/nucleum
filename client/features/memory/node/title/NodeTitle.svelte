<script lang="ts">
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import NodeTitleLabelPart from "@nucleum/features/memory/node/title/NodeTitleLabelPart.svelte";
  import type { IActiveNode } from "@nucleum/features/memory/node/node.type";
  import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
  import context from "@nucleum/client/runtime/context.store";
  import TextInputOnKeyboardToolbar from "@21n/ui/elements/input/TextInputOnKeyboardToolbar.svelte";
  import RecordStarStatusFeedback from "@nucleum/features/records/RecordStarStatusFeedback.svelte";
  import { registerEditModeFinisher } from "@nucleum/shared-state/resources/edit-mode-finish";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { registerTitleRenamer } from "@nucleum/features/records/title-rename";
  import { resolveTitleSaveQueue } from "@nucleum/features/records/title-save-queue";
  let {
    node,
    accessPoint = ResourceAccessPoint.SELF,
    onLabelChange = undefined,
    onEditModeChange = undefined
  }: {
    node: IActiveNode;
    accessPoint?: ResourceAccessPoint;
    /** Saves the title; the field closes once a returned promise resolves. */
    onLabelChange?:
      | ((label: string, isFieldClosed?: boolean) => unknown)
      | undefined;
    onEditModeChange?: ((value: boolean) => void) | undefined;
  } = $props();
  let previousLabel = node.label;
  let isKeyboardEditorMounted = false;
  let keyboardEditorRef: TextInputOnKeyboardToolbar;
  let textInputRef: TextInput;
  let releaseRenamer: (() => void) | undefined;

  /** A clip has no store: its label is written here, and its field closes right away. */
  const isClip = $derived(accessPoint === ResourceAccessPoint.CLIPPER);
  let draft = $state("");

  /** Keeps what is typed out of the title until it is saved. */
  function setDraft(value: string) {
    draft = value;
    if (!isClip) node.titleDraft = value;
  }

  function propagateLabelChange(label: string, isFieldClosed = false) {
    if (isClip) node.label = label;
    return onLabelChange?.(label, isFieldClosed);
  }

  function propagateEditModeChange(value: boolean) {
    if (!value) releaseRenamer?.();
    onEditModeChange?.(value);
  }

  /** The title to go back to, also when this field opened during a rename. */
  function resolveOriginalLabel() {
    return "labelBeforeEdit" in node ? node.labelBeforeEdit : previousLabel;
  }

  function focusField() {
    textInputRef?.focus();
    keyboardEditorRef?.focus();
  }

  const nodeId = $derived(node.id);
  const isFieldOpen = $derived(!!node.isInEditMode && !node.focusedBlock);
  const queue = $derived(resolveTitleSaveQueue(nodeId.toString()));

  /** Uses the title a pending write will leave behind as the starting value. */
  function resolveTitle() {
    const label = node.label ?? "";
    return isClip ? label : queue.resolveLatestLabel(label) ?? label;
  }

  /** Mirrors the current title or a draft from this field or the one it replaced. */
  $effect.pre(() => {
    if (isFieldOpen) draft = node.titleDraft ?? resolveTitle();
  });

  function saveTitle(next: string, isFieldClosed = false) {
    if (next === queue.resolveLatestLabel(node.label ?? ""))
      return queue.resolveLatestSave();
    return queue.submit(next, (label) =>
      Promise.resolve(propagateLabelChange(label, isFieldClosed))
    ).save;
  }

  /**
   * Saves the shared draft, whichever field edited it, or else the title the
   * field shows, which a failed restore leaves different from the stored one. A finish that outlives
   * its editing session must leave the next session alone.
   */
  async function saveOpenTitle(close = false) {
    if (!isFieldOpen) return true;
    const titleQueue = queue;
    const session = titleQueue.session;
    const isCurrent = () =>
      isFieldOpen && queue === titleQueue && queue.session === session;
    while (isCurrent()) {
      const next = node.titleDraft ?? draft;
      try {
        await saveTitle(next);
      } catch (error) {
        logger.error({ at: "NodeTitle.save", error });
        if (isCurrent()) {
          draft = node.titleDraft ?? draft;
          focusField();
        }
        return false;
      }
      if (isCurrent() && next === (node.titleDraft ?? draft)) {
        if (close) propagateEditModeChange(false);
        return true;
      }
    }
    return false;
  }

  function finish() {
    if (!isClip) return saveOpenTitle(true);
    void propagateLabelChange(draft);
    propagateEditModeChange(false);
  }

  function cancel() {
    const original = resolveOriginalLabel() ?? "";
    delete node.titleDraft;
    isKeyboardEditorMounted = false;
    if (!isClip) queue.endSession();
    const save = isClip ? propagateLabelChange(original) : saveTitle(original, true);
    void Promise.resolve(save).catch((error) =>
      logger.error({ at: "NodeTitle.cancel", error })
    );
    propagateEditModeChange(false);
  }

  /**
   * While the field is open, the menu's Rename returns to it and closing edit
   * mode elsewhere saves it first.
   */
  $effect(() => {
    if (!isFieldOpen || !nodeId) return;
    const titleQueue = !isClip ? queue : undefined;
    const unregisterRenamer = registerTitleRenamer(nodeId, focusField);
    releaseRenamer = unregisterRenamer;
    const unregisterFinisher = registerEditModeFinisher(nodeId.toString(), async () => {
      if (!isClip) return saveOpenTitle();
      finish();
      return true;
    });
    return () => {
      titleQueue?.endSession();
      unregisterRenamer();
      unregisterFinisher();
    };
  });
</script>

<div
  class={cn("flex items-center flex-1 min-w-0 gap-2", {
    "max-w-fit": !node.isInEditMode,
    "h-12": accessPoint !== ResourceAccessPoint.CLIPPER
  })}
>
  {#if !node.focusedBlock}
    {#if node.isInEditMode}
      {#if $context.isTouchDevice}
        <TextInputOnKeyboardToolbar
          bind:value={() => draft, setDraft}
          bind:this={keyboardEditorRef}
          onDebouncedChange={(event) => {
            if (!isFieldOpen) return;
            const save = isClip
              ? propagateLabelChange(event.detail)
              : saveTitle(node.titleDraft ?? resolveTitle());
            void Promise.resolve(save).catch(
              (error) => logger.error({ at: "NodeTitle.autosave", error })
            );
          }}
          onMount={() => {
            isKeyboardEditorMounted = true;
            keyboardEditorRef?.focus();
          }}
          onSave={finish}
          onCancel={cancel}
        />
      {/if}
      <TextInput
        size={Size.xl}
        bind:value={() => draft, setDraft}
        bind:this={textInputRef}
        placeholder="Enter title"
        width="w-full"
        onMount={focusField}
        isPreserveKeyboardToolbar={isKeyboardEditorMounted}
        isShowSaveControl={true}
        onEnter={isClip ? finish : undefined}
        onKeydown={({ detail }) => {
          if (isClip || detail.key !== "Enter" || detail.repeat || detail.isComposing)
            return;
          detail.preventDefault();
          detail.stopPropagation();
          void finish();
        }}
        onSave={finish}
        onCancel={cancel}
      />
    {:else}
      <span class="text-start truncate">
        <NodeTitleLabelPart
          item={node}
          isNodePageContext={true}
          {accessPoint}
          onClick={() => {
            previousLabel = resolveTitle();
            propagateEditModeChange(true);
          }}
        />
      </span>
    {/if}
    <RecordStarStatusFeedback isStarred={node.isStarred} />
  {/if}
</div>
