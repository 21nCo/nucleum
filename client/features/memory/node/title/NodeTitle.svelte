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
  import { createCopyEditDraft } from "@nucleum/features/records/resource.actions";
  import { onDestroy } from "svelte";
  import {
    createEnterPress,
    registerTitleRenamer
  } from "@nucleum/features/records/title-rename";
  type LabelChange = (label: string) => void | Promise<void>;
  let {
    node,
    accessPoint = ResourceAccessPoint.SELF,
    isCopyDraftEnabled = false,
    onLabelChange = undefined,
    onEditModeChange = undefined
  }: {
    node: IActiveNode;
    accessPoint?: ResourceAccessPoint;
    isCopyDraftEnabled?: boolean;
    onLabelChange?: LabelChange | undefined;
    onEditModeChange?: ((value: boolean) => void) | undefined;
  } = $props();
  let previousLabel = node.label;
  let isKeyboardEditorMounted = false;
  let isAutosaveDraft = false;
  let keyboardEditorRef: TextInputOnKeyboardToolbar;
  let textInputRef: TextInput;
  const enterPress = createEnterPress();

  const labelDraft = createCopyEditDraft(
    () => node.id,
    async ({ label, save }: { label: string; save: LabelChange | undefined }) =>
      save?.(label)
  );
  onDestroy(() => {
    if (isAutosaveDraft) labelDraft.dispose();
    else labelDraft.cancel();
  });

  function updateLabel(label: string | undefined, autosave = false) {
    node.label = label;
    if (isCopyDraftEnabled) {
      isAutosaveDraft = autosave;
      labelDraft.schedule({ label: label ?? "", save: onLabelChange });
    }
  }

  function saveLabel(label = node.label ?? "") {
    if (isCopyDraftEnabled) void labelDraft.flush().catch(() => undefined);
    else void onLabelChange?.(label);
  }

  function propagateEditModeChange(value: boolean) {
    onEditModeChange?.(value);
  }

  const nodeId = $derived(node.id);
  const isFieldOpen = $derived(!!node.isInEditMode && !node.focusedBlock);

  /** While the field is open, the menu's Rename returns to it. */
  $effect(() => {
    if (!isFieldOpen || !nodeId) return;
    return registerTitleRenamer(nodeId, () => textInputRef?.focus());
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
          bind:value={() => node.label ?? "", (label) => updateLabel(label, true)}
          bind:this={keyboardEditorRef}
          onDebouncedChange={(event) => {
            saveLabel(event.detail);
          }}
          onMount={() => {
            isKeyboardEditorMounted = true;
            keyboardEditorRef?.focus();
          }}
          onSave={() => {
            if (isCopyDraftEnabled) saveLabel();
            propagateEditModeChange(false);
          }}
          onCancel={() => {
            updateLabel(previousLabel);
            isKeyboardEditorMounted = false;
            saveLabel();
            propagateEditModeChange(false);
          }}
        />
      {/if}
      <TextInput
        size={Size.xl}
        bind:value={() => node.label, updateLabel}
        bind:this={textInputRef}
        placeholder="Enter title"
        width="w-full"
        onMount={() => {
          textInputRef?.focus();
          keyboardEditorRef?.focus();
        }}
        isPreserveKeyboardToolbar={isKeyboardEditorMounted}
        isShowSaveControl={true}
        onKeydown={({ detail }) => enterPress.press(detail)}
        onEnter={() => {
          if (!enterPress.release()) return;
          saveLabel();
          propagateEditModeChange(false);
        }}
        onSave={() => {
          saveLabel();
          propagateEditModeChange(false);
        }}
        onCancel={() => {
          updateLabel(previousLabel);
          saveLabel();
          propagateEditModeChange(false);
        }}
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
