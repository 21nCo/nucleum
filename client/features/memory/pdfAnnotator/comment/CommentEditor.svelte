<script lang="ts">
  import { AnnotationType } from "@nucleum/features/memory/pdfAnnotator/pdfAnnotator.type";
  import DatePicker from "@21n/ui/elements/datetime/DatePicker.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import TextArea from "@21n/ui/elements/input/TextArea.svelte";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import { ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";

  let {
    annotationMode = $bindable(),
    style = "",
    dueDate: initialDueDate = new Date(),
    comment: initialComment = "",
    editingItemType,
    onSave = undefined,
    onUpdate = undefined,
    onCancel = undefined,
    onEscape = undefined
  }: {
    annotationMode?: AnnotationType;
    style?: string;
    dueDate?: Date;
    comment?: string;
    editingItemType: string;
    onSave?: ((detail: { comment: string; dueDate?: Date }) => void) | undefined;
    onUpdate?: ((comment: string) => void) | undefined;
    onCancel?: (() => void) | undefined;
    /** Escape pressed without Cmd in the comment field. */
    onEscape?: (() => void) | undefined;
  } = $props();

  let dueDate = $state(initialDueDate);
  let comment = $state(initialComment);
  let commentField = $state<HTMLTextAreaElement>();

  $effect(() => {
    comment = initialComment;
    dueDate = initialDueDate;
  });

  function isEditingMode() {
    return comment.length > 0;
  }

  function isTaskMode() {
    return (
      (annotationMode === AnnotationType.TASK &&
        editingItemType != AnnotationType.TASK) ||
      editingItemType === AnnotationType.TASK
    );
  }

  function handleKeydownCapture(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.metaKey || event.target !== commentField)
      return;
    event.stopPropagation();
    onEscape?.();
  }

  function onSaveClick() {
    if (isTaskMode()) {
      onSave?.({ comment, dueDate });
      return;
    }

    onSave?.({ comment });
  }
</script>

<div
  data-pdf-annotation-overlay
  {style}
  role="presentation"
  tabindex="-1"
  class="border border-brs3 bg-bgs2 rounded-md p-2"
  onclick={(event) => event.stopPropagation()}
  onmousedown={(event) => event.stopPropagation()}
  onkeydowncapture={handleKeydownCapture}
>
  <div
    class="mb-1.5 min-w-52 min-h-20 text-b3 bg-bgs1 rounded-md p-2"
    role="presentation"
    onclick={(event) => {
      if (event.target === event.currentTarget) commentField?.focus();
    }}
  >
    <TextArea
      style={InputStyle.PLAIN}
      rows={3}
      placeholder="Enter your comment"
      isPlainContainer
      bubbleKeydown
      bind:value={comment}
      bind:ref={commentField}
    />
  </div>
  {#if isTaskMode()}
    <DatePicker bind:date={dueDate} />
  {/if}
  <div class="flex justify-end gap-1 items-center">
    {#if isEditingMode()}
      <Button
        size={Size.xs}
        type={ButtonVariant.PRIMARY}
        label="Update"
        onclick={() => onUpdate?.(comment)}
      />
    {:else}
      <Button
        size={Size.xs}
        type={ButtonVariant.PRIMARY}
        label="Save"
        onclick={onSaveClick}
      />
    {/if}
    <Button
      size={Size.xs}
      parentBgIndex={2}
      label="Cancel"
      onclick={() => onCancel?.()}
    />
  </div>
</div>
