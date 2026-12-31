<script lang="ts">
  import { fromAction } from "svelte/attachments";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { onDestroy, untrack } from "svelte";
  import { isInPlaceResource } from "@nucleum/shared-state/resources/in-place-resource";
  import { cn } from "@21n/ui/environment/presentation";
  import type { AccessMode } from "@nucleum/datafn/resource.type";

  import InlineMarkdownTextInput from "@nucleum/features/memory/markdown/content/InlineMarkdownTextInput.svelte";

  import { type IActiveNodeStore } from "@nucleum/features/memory/node/node.store";
  import { ignoreReportedSaveError } from "@nucleum/features/records/reported-save-error";
  import { flushHeldSaves, isHoldingSaves } from "@nucleum/features/memory/node/held-note-saves";
  import {
    canHaveTraces,
    socialPostNodeTypeList
  } from "@nucleum/features/memory/node/node.type";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";

  import { focusById } from "@21n/ui/actions/focusById.action";
  import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
  import InfoCard from "@nucleum/features/memory/node/metadata/InfoCard.svelte";
  import { resolveNodeLabel } from "../node.utils";
  import NodeTitle from "../title/NodeTitle.svelte";
  import CollectionsLane from "../floatingBar/CollectionsLane.svelte";
  import PropertiesPane from "@nucleum/features/collections/properties/PropertiesPane.svelte";
  import OverviewSection from "@nucleum/features/records/overview/OverviewSection.svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import WebNodeUrlSegment from "../content/web/WebNodeUrlSegment.svelte";
  import SocialPostActions from "../content/web/SocialPostActions.svelte";
  import ParentRow from "./ParentRow.svelte";
  import {
    contextZone,
    isResourceInContextZone
  } from "@nucleum/shell/topNav/contextZone/context-zone";
  import view from "@21n/ui/environment/view.store";
  import DetailList, {
    type DetailItem
  } from "@nucleum/features/records/overview/DetailList.svelte";
  import { useRightPanelDesign } from "@nucleum/features/records/right-panel-design.svelte";
  import { createCopyEditDraft } from "@nucleum/features/records/resource.actions";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  let {
    node,
    accessMode = undefined,
    isBesideContent = false
  }: {
    node: IActiveNodeStore;
    /**
     * Sits beside a note's content, which already shows the title, so the
     * panel leaves the title out and keeps the page's background.
     */
    isBesideContent?: boolean;
    /** Mode this view of the node is open in; views share one store. */
    accessMode?: AccessMode;
  } = $props();
  let _notes = $state($node.notes ?? "");
  let pendingNotes: string | undefined;
  let isClosed = false;
  const notesInputId = generateSimpleRandomId();

  /** Keeps the preview in step with edits made in the full Side note panel. */
  const savedNotes = $derived($node.notes ?? "");
  $effect(() => {
    const nextNotes = savedNotes;
    if (pendingNotes === undefined && nextNotes !== untrack(() => _notes)) _notes = nextNotes;
  });

  /** A locked, archived or trashed note's side note can be read, not edited. */
  const isNotesReadOnly = $derived(
    !!(
      $node.isInReadOnlyMode ||
      $node.isLocked ||
      $node.isArchived ||
      $node.trashedAt != null
    )
  );
  const notesDraft = createCopyEditDraft(() => node.id, async (notes: string) => {
    try {
      if (isNotesReadOnly) throw new Error("The side note is read-only");
      await node.modifyChecked({ notes });
      if (pendingNotes === notes) pendingNotes = undefined;
    } catch (error) {
      toasts.error("Couldn't save side note");
      throw error;
    }
  }, 1000);

  function onNotesChange(e: CustomEvent<string | undefined>) {
    if (isNotesReadOnly) return;
    _notes = e.detail ?? "";
    pendingNotes = _notes;
    if (isHoldingSaves()) {
      const notes = pendingNotes;
      void node.modify({ notes }, { isDebounced: true }).then(() => {
        if (pendingNotes === notes) pendingNotes = undefined;
      }, ignoreReportedSaveError);
    } else notesDraft.schedule(pendingNotes);
  }

  /** Opens the full Side note panel with the text typed so far. */
  async function expandSideNote() {
    const originalNode = node;
    try {
      if (isHoldingSaves() && pendingNotes !== undefined) await node.modifyChecked({ notes: pendingNotes });
      else await notesDraft.retry();
    } catch {
      return;
    }
    if (!isClosed && originalNode === node) node.switchPanel(ResourcePanelType.SIDENOTES);
  }

  onDestroy(() => {
    isClosed = true;
    notesDraft.dispose();
    if (isHoldingSaves()) flushHeldSaves();
  });

  /** Background level the panel's cards sit on. */
  const bgIndex = $derived(isBesideContent ? 1 : 2);
  let _label = $derived(resolveNodeLabel($node));
  /** The note's source link, for notes saved from the web. */
  const url = $derived<string | undefined>(
    "url" in $node && $node.url ? $node.url : undefined
  );
  /** The note this one came from, as stored or as the label resolves it. */
  const parentRef = $derived.by(() => {
    const stored = ($node as any).parent;
    if (stored && typeof stored === "object" && !Array.isArray(stored) && stored.id)
      return stored;
    if (_label && typeof _label === "object" && "parent" in _label && _label.parent?.id)
      return { id: String(_label.parent.id), label: _label.parent.label };
    return undefined;
  });
  /** The note's details, as tiles in the current design and a list in cards. */
  const details = $derived.by<DetailItem[]>(() => {
    const items: DetailItem[] = [];
    items.push({
      label: "Saved",
      value: new Date($node.createdAt).toISOString(),
      onclick: () => node.switchPanel(ResourcePanelType.METADATA)
    });
    if ($node.updatedAt)
      items.push({
        label: "Updated",
        value: new Date($node.updatedAt).toISOString(),
        onclick: () => node.switchPanel(ResourcePanelType.METADATA)
      });
    items.push({
      label: "Links",
      value: $node.links?.length || 0,
      onclick: () => node.switchPanel(ResourcePanelType.LINKS)
    });
    if (canHaveTraces.includes($node.contentType))
      items.push({
        label: "Bookmarks",
        value: $node.clips?.length || 0,
        onclick: () => node.switchPanel(ResourcePanelType.BOOKMARKS)
      });
    return items;
  });

  const isContextZoneHosted = contextZone.isHosted;
  /** Shown inside another page, such as an item opened in a space. */
  const isInPlaceView = isInPlaceResource();
  /** The right panel design the overview follows beside a note. */
  const design = useRightPanelDesign();
  const isTitleInContextZone = $derived(
    isResourceInContextZone(
      $isContextZoneHosted,
      $view,
      accessMode,
      isInPlaceView
    )
  );
</script>

{#snippet detailsSection()}
  <OverviewSection
    title="Details"
    actionIcon="ph:file-light"
    actionLabel="Open metadata"
    actionTestId="overview-details-metadata"
    onAction={() => node.switchPanel(ResourcePanelType.METADATA)}
    testId="overview-details"
  >
    {#if $design === "current"}
      <div class="w-full grid grid-cols-2 gap-2">
        {#each details as detail (detail.label)}
          <InfoCard
            label={detail.label}
            value={detail.value}
            parentBgIndex={bgIndex}
            onclick={detail.onclick}
          />
        {/each}
      </div>
    {:else}
      <DetailList {details} />
    {/if}
  </OverviewSection>
{/snippet}

{#snippet sideNoteInput(placeholder: string)}
  <InlineMarkdownTextInput
    id={notesInputId}
    {placeholder}
    bind:content={_notes}
    isReadOnly={isNotesReadOnly}
    onChange={onNotesChange}
  />
{/snippet}

{#snippet sideNoteSection()}
  <OverviewSection
    title="Side note"
    actionIcon="expand"
    actionLabel="Expand side note"
    actionTestId="overview-side-note-expand"
    onAction={expandSideNote}
    testId="overview-side-note"
  >
    <UnstyledButton
      type="button"
      class={cn(
        "flex w-full max-h-64 overflow-y-auto text-left",
        $design === "cards"
          ? "min-h-20 py-1"
          : [
              "min-h-24 rounded-md px-3 py-2",
              isBesideContent ? "bg-bgs2" : "bg-bgs1"
            ]
      )}
      {@attach fromAction(focusById, () => notesInputId)}
    >
      {@render sideNoteInput("Write a side note…")}
    </UnstyledButton>
  </OverviewSection>
{/snippet}

<div
  class={cn("flex flex-col w-full h-full", {
    "bg-bgs2": !isBesideContent && $design === "current"
  })}
>
  {#if !isTitleInContextZone && !isBesideContent}
    <section class="flex flex-col cw:px-2 px-3 pb-6">
      <div class="flex w-full justify-between py-2">
        <NodeTitle
          node={$node}
          onLabelInput={node.holdLabel}
          isCopyDraftEnabled={$node.contentType === NodeType.NODULAR_MARKDOWN}
          onLabelChange={(label) => $node.contentType === NodeType.NODULAR_MARKDOWN
            ? node.modifyChecked({ label })
            : node.modify({ label })}
          onEditModeChange={(value) => {
            node.toggleEditMode(value);
          }}
        />
      </div>
      <div class="flex w-full justify-between">
        <CollectionsLane {node} />
      </div>
    </section>
  {/if}
  <section
    class={cn("overflow-y-auto w-full flex flex-col", {
      "gap-6 cw:px-2 px-3 pb-6": $design === "current",
      "gap-3 px-3 pb-4 pt-1": $design === "cards",
      "pt-4 cw:pt-3":
        $design === "current" && (isTitleInContextZone || isBesideContent)
    })}
    data-testid="node-overview-panel"
  >
    {#if $design === "cards"}
      {#if parentRef}<ParentRow parent={parentRef} look="row" origin={String($node.id)} />{/if}
      {#if url}
        <div class="w-full">
          {#if socialPostNodeTypeList.has($node.contentType)}
            <SocialPostActions node={$node} look="primary" />
          {:else}
            <WebNodeUrlSegment {url} look="field" />
          {/if}
        </div>
      {/if}
    {:else if parentRef || url}
      <div
        class={cn("w-auto -mx-3 cw:-mx-2", {
          "-mt-4 cw:-mt-3": isTitleInContextZone || isBesideContent
        })}
      >
        {#if parentRef}<ParentRow parent={parentRef} look="boxed" origin={String($node.id)} />{/if}
        {#if url}
          {#if socialPostNodeTypeList.has($node.contentType)}
            <SocialPostActions node={$node} look="boxed" />
          {:else}
            <WebNodeUrlSegment {url} />
          {/if}
        {/if}
      </div>
    {/if}
    <PropertiesPane
      item={node}
      resource={Resource.node}
      isPinnedOnly={true}
      parentBgIndex={bgIndex}
      onShowAll={() => node.switchPanel(ResourcePanelType.PROPERTIES)}
    />
    {@render sideNoteSection()}
    {@render detailsSection()}
  </section>
</div>
