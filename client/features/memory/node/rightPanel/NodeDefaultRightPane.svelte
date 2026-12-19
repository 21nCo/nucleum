<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { isInPlaceResource } from "@nucleum/shared-state/resources/in-place-resource";
  import { cn } from "@21n/ui/environment/presentation";
  import type { AccessMode } from "@nucleum/datafn/resource.type";
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import InlineMarkdownTextInput from "@nucleum/features/memory/markdown/content/InlineMarkdownTextInput.svelte";

  import { type IActiveNodeStore } from "@nucleum/features/memory/node/node.store";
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
  import WebNodeUrlSegment from "../content/web/WebNodeUrlSegment.svelte";
  import SocialPostActions from "../content/web/SocialPostActions.svelte";
  import ParentRow from "./ParentRow.svelte";
  import { Variants } from "@iterbar/svelte";
  import {
    contextZone,
    isResourceInContextZone
  } from "@nucleum/shell/topNav/contextZone/context-zone";
  import view from "@21n/ui/environment/view.store";
  import DetailRow from "@nucleum/features/records/overview/DetailRow.svelte";
  import { useRightPanelDesign } from "@nucleum/features/records/right-panel-design.svelte";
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
  const notesInputId = generateSimpleRandomId();

  /** Keeps the preview in step with edits made in the full Side note panel. */
  const savedNotes = $derived($node.notes ?? "");
  $effect(() => {
    const nextNotes = savedNotes;
    if (nextNotes !== untrack(() => _notes)) _notes = nextNotes;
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
  /** Set once the panel closes, so its editor's delayed save is dropped. */
  let isClosed = false;

  function onNotesChange(e: CustomEvent<string | undefined>) {
    if (isClosed || isNotesReadOnly) return;
    _notes = e.detail ?? "";
    node.modify({ notes: _notes });
  }

  /** Saves a side note typed here that its delayed save has not sent yet. */
  function flushNotes() {
    if (isClosed || isNotesReadOnly) return;
    if (_notes !== ($node.notes ?? "")) node.modify({ notes: _notes });
  }

  /** Opens the full Side note panel with the text typed so far. */
  function expandSideNote() {
    flushNotes();
    node.switchPanel(ResourcePanelType.SIDENOTES);
  }

  /** Opens the note's parent, as the Parent detail does. */
  function openParent(event: MouseEvent) {
    if (!_label || typeof _label !== "object" || !("parent" in _label)) return;
    if (!_label.parent.id) return;
    navigation.resourceClickHandler(event, _label.parent.id, {
      origin: $node.id
    });
  }

  onDestroy(() => {
    flushNotes();
    isClosed = true;
  });

  /** Background level the panel's cards sit on. */
  const bgIndex = $derived(isBesideContent ? 1 : 2);
  let _label = $derived(resolveNodeLabel($node));
  /** The note this one came from, as stored or as the label resolves it. */
  const parentRef = $derived.by(() => {
    const stored = ($node as any).parent;
    if (stored && typeof stored === "object" && !Array.isArray(stored) && stored.id)
      return stored;
    if (_label && typeof _label === "object" && "parent" in _label && _label.parent?.id)
      return { id: String(_label.parent.id), label: _label.parent.label };
    return undefined;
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
        {#if _label && typeof _label === "object" && "parent" in _label}
          <InfoCard
            label="Parent"
            value={_label.parent.label}
            parentBgIndex={bgIndex}
            span="col-span-2"
            onclick={openParent}
          />
        {/if}
        <InfoCard
          label="Saved"
          value={new Date($node.createdAt).toISOString()}
          parentBgIndex={bgIndex}
          onclick={() => node.switchPanel(ResourcePanelType.METADATA)}
        />
        {#if $node.updatedAt}
          <InfoCard
            label="Updated"
            value={new Date($node.updatedAt).toISOString()}
            parentBgIndex={bgIndex}
            onclick={() => node.switchPanel(ResourcePanelType.METADATA)}
          />
        {/if}
        <InfoCard
          label="Links"
          value={$node.links?.length || 0}
          parentBgIndex={bgIndex}
          onclick={() => node.switchPanel(ResourcePanelType.LINKS)}
        />
        {#if canHaveTraces.includes($node.contentType)}
          <InfoCard
            label="Bookmarks"
            value={$node.clips?.length || 0}
            parentBgIndex={bgIndex}
            onclick={() => node.switchPanel(ResourcePanelType.BOOKMARKS)}
          />
        {/if}
      </div>
    {:else}
      <div class="w-full grid grid-cols-[auto_1fr] gap-x-6">
        {#if _label && typeof _label === "object" && "parent" in _label}
          <DetailRow
            label="Parent"
            value={_label.parent.label}
            onclick={openParent}
          />
        {/if}
        <DetailRow
          label="Saved"
          value={new Date($node.createdAt).toISOString()}
          onclick={() => node.switchPanel(ResourcePanelType.METADATA)}
        />
        {#if $node.updatedAt}
          <DetailRow
            label="Updated"
            value={new Date($node.updatedAt).toISOString()}
            onclick={() => node.switchPanel(ResourcePanelType.METADATA)}
          />
        {/if}
        <DetailRow
          label="Links"
          value={$node.links?.length || 0}
          onclick={() => node.switchPanel(ResourcePanelType.LINKS)}
        />
        {#if canHaveTraces.includes($node.contentType)}
          <DetailRow
            label="Bookmarks"
            value={$node.clips?.length || 0}
            onclick={() => node.switchPanel(ResourcePanelType.BOOKMARKS)}
          />
        {/if}
      </div>
    {/if}
  </OverviewSection>
{/snippet}

{#snippet sideNoteInput(placeholder: string)}
  <InlineMarkdownTextInput
    id={notesInputId}
    {placeholder}
    bind:content={_notes}
    isReadOnly={isNotesReadOnly}
    onDebouncedChange={onNotesChange}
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
    <button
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
      use:focusById={notesInputId}
    >
      {@render sideNoteInput("Write a side note…")}
    </button>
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
          onLabelChange={() => {
            if ($node.label !== undefined) node.modify({ label: $node.label });
          }}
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
    {#if parentRef && $design === "cards"}
      {#snippet parentChip()}<ParentRow parent={parentRef} look="chip" />{/snippet}
      {#snippet parentRowLook()}<ParentRow parent={parentRef} look="row" />{/snippet}
      {#snippet parentCard()}<ParentRow parent={parentRef} look="card" />{/snippet}
      {#snippet parentNone()}{/snippet}
      <Variants
        slot="parent-row"
        variants={{
          row: { snippet: parentRowLook },
          chip: { snippet: parentChip },
          card: { snippet: parentCard },
          today: { snippet: parentNone }
        }}
        descriptions={{
          row: "After Squarespace's navigation rows: a full-width row with the parent's icon, kind, title and a chevron",
          chip: "After Airtable's linked records: From and the parent as a small bordered chip",
          card: "After Telescope's connections: a card with the parent's preview image, kind and title",
          today: "Today: no row, the parent only in Details"
        }}
        default="row"
      />
    {:else if parentRef && !("url" in $node && $node.url)}
      <div
        class={cn("w-auto -mx-3 cw:-mx-2", {
          "-mt-4 cw:-mt-3": isTitleInContextZone || isBesideContent
        })}
      >
        <ParentRow parent={parentRef} look="boxed" />
      </div>
    {/if}
    {#if "url" in $node && $node.url}
      {@const url = $node.url}
      {#if socialPostNodeTypeList.has($node.contentType)}
        {#if $design === "cards"}
          <div class="w-full">
            <SocialPostActions node={$node} look="primary" />
          </div>
        {:else}
          <div
            class={cn("w-auto -mx-3 cw:-mx-2", {
              "-mt-4 cw:-mt-3":
                $design === "current" && (isTitleInContextZone || isBesideContent)
            })}
          >
            {#if parentRef}<ParentRow parent={parentRef} look="boxed" />{/if}
            <SocialPostActions node={$node} look="boxed" />
          </div>
        {/if}
      {:else if $design === "cards"}
        <div class="w-full"><WebNodeUrlSegment {url} look="field" /></div>
      {:else}
        <div
          class={cn("w-auto -mx-3 cw:-mx-2", {
            "-mt-4 cw:-mt-3":
              $design === "current" && (isTitleInContextZone || isBesideContent)
          })}
        >
          {#if parentRef}<ParentRow parent={parentRef} look="boxed" />{/if}
          <WebNodeUrlSegment {url} />
        </div>
      {/if}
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
