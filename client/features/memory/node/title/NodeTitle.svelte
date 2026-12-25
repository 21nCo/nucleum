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
  let {
    node,
    accessPoint = ResourceAccessPoint.SELF,
    onLabelChange = undefined,
    onEditModeChange = undefined
  }: {
    node: IActiveNode;
    accessPoint?: ResourceAccessPoint;
    /** Saves the title; the field closes once a returned promise resolves. */
    onLabelChange?: ((label: string) => unknown) | undefined;
    onEditModeChange?: ((value: boolean) => void) | undefined;
  } = $props();
  let previousLabel = node.label;
  let isKeyboardEditorMounted = false;
  let keyboardEditorRef: TextInputOnKeyboardToolbar;
  let textInputRef: TextInput;

  /** A clip has no store: its label is written here, and its field closes right away. */
  const isClip = $derived(accessPoint === ResourceAccessPoint.CLIPPER);
  let draft = $state("");

  /** Keeps what is typed out of the title until it is saved. */
  function setDraft(value: string) {
    draft = value;
    if (!isClip) node.titleDraft = value;
  }

  function propagateLabelChange(label: string) {
    if (isClip) node.label = label;
    return onLabelChange?.(label);
  }

  function propagateEditModeChange(value: boolean) {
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

  /** Shows the saved title until something is typed, here or in a field this one replaced. */
  $effect.pre(() => {
    if (isFieldOpen) draft = node.titleDraft ?? node.label ?? "";
  });

  let pendingFinish: Promise<boolean> | undefined;

  /**
   * Saves the typed title, then closes the field. When the save fails the
   * field stays open with the title in it, so confirming again retries it.
   */
  function finish() {
    pendingFinish ??= saveAndClose().finally(() => (pendingFinish = undefined));
    return pendingFinish;
  }

  async function saveAndClose() {
    if (isClip) {
      void propagateLabelChange(draft);
      propagateEditModeChange(false);
      return true;
    }
    let saved = node.label ?? "";
    while (isFieldOpen && draft !== saved) {
      const next = draft;
      try {
        await propagateLabelChange(next);
      } catch (error) {
        logger.error({ at: "NodeTitle.save", error });
        focusField();
        return false;
      }
      saved = next;
    }
    if (!isFieldOpen) return true;
    delete node.titleDraft;
    propagateEditModeChange(false);
    return true;
  }

  function cancel() {
    const original = resolveOriginalLabel() ?? "";
    delete node.titleDraft;
    isKeyboardEditorMounted = false;
    if (isClip || original !== (node.label ?? "") || pendingFinish)
      void Promise.resolve(propagateLabelChange(original)).catch((error) =>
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
    const releases = [
      registerTitleRenamer(nodeId, focusField),
      registerEditModeFinisher(nodeId.toString(), finish)
    ];
    return () => releases.forEach((release) => release());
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
            void Promise.resolve(propagateLabelChange(event.detail)).catch(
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
        onEnter={finish}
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
            previousLabel = node.label;
            propagateEditModeChange(true);
          }}
        />
      </span>
    {/if}
    <RecordStarStatusFeedback isStarred={node.isStarred} />
  {/if}
</div>
