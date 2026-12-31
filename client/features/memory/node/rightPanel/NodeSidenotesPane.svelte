<script lang="ts">
  import { onDestroy } from "svelte";
  import { fromAction } from "svelte/attachments";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import InlineMarkdownTextInput from "@nucleum/features/memory/markdown/content/InlineMarkdownTextInput.svelte";
  import type { IActiveNodeStore } from "@nucleum/features/memory/node/node.store";
  import { ignoreReportedSaveError } from "@nucleum/features/records/reported-save-error";
  import {
    flushHeldSaves,
    isHoldingSaves
  } from "@nucleum/features/memory/node/held-note-saves";
  import { focusById } from "@21n/ui/actions/focusById.action";
  import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";

  let { node }: { node: IActiveNodeStore } = $props();
  let notesContent = $state($node.notes ?? "");
  const inputId = generateSimpleRandomId();

  $effect(() => {
    const nextNotes = $node.notes ?? "";
    if (nextNotes !== notesContent) {
      notesContent = nextNotes;
    }
  });

  /** A locked, archived or trashed note's side note can be read, not edited. */
  const isReadOnly = $derived(
    !!(
      $node.isInReadOnlyMode ||
      $node.isLocked ||
      $node.isArchived ||
      $node.trashedAt != null
    )
  );

  function onChange(event: CustomEvent<string | undefined>) {
    if (isReadOnly) return;
    notesContent = event.detail ?? "";
    node
      .modify({ notes: notesContent }, { isDebounced: isHoldingSaves() })
      .catch(ignoreReportedSaveError);
  }

  onDestroy(flushHeldSaves);
</script>

<div class="h-full w-full flex items-center justify-center overflow-y-auto">
  <UnstyledButton
    class="bg-bgs2 rounded-md p-2 w-full h-full flex overflow-y-auto"
    {@attach fromAction(focusById, () => inputId)}
  >
    <InlineMarkdownTextInput
      id={inputId}
      placeholder="Add notes"
      bind:content={notesContent}
      {isReadOnly}
      onChange={onChange}
    />
  </UnstyledButton>
</div>
