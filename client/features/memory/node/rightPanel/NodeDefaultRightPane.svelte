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
  import {
    contextZone,
    isResourceInContextZone
  } from "@nucleum/shell/topNav/contextZone/context-zone";
  import view from "@21n/ui/environment/view.store";
  import DetailRow from "@nucleum/features/records/overview/DetailRow.svelte";
  import { useRightPanelDesign } from "@nucleum/features/records/right-panel-design.svelte";
  import { Variants } from "@iterbar/svelte";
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
    {#if "url" in $node && $node.url}
      {@const url = $node.url}
      {#if socialPostNodeTypeList.has($node.contentType)}
        {#if $design === "cards"}
          {#snippet actions(look: "outlined" | "soft" | "primary" | "chips")}
            <div class="w-full"><SocialPostActions node={$node} {look} /></div>
          {/snippet}
          {#snippet outlinedActions()}{@render actions("outlined")}{/snippet}
          {#snippet softActions()}{@render actions("soft")}{/snippet}
          {#snippet primaryActions()}{@render actions("primary")}{/snippet}
          {#snippet chipActions()}{@render actions("chips")}{/snippet}
          <Variants
            slot="panel-post-actions"
            variants={{
              outlined: { snippet: outlinedActions },
              soft: { snippet: softActions },
              primary: { snippet: primaryActions },
              chips: { snippet: chipActions }
            }}
            descriptions={{
              outlined: "Today's two outlined buttons, for comparison",
              soft: "After fal: equal filled buttons with no border, icon and label",
              primary: "After Frame.io and Aboard: Open on X as one filled button, copy as an icon button beside it",
              chips: "After fal's request page: small icon and label chips, left aligned, no box"
            }}
            default="soft"
          />
        {:else}
          <div
            class={cn("w-auto -mx-3 cw:-mx-2", {
              "-mt-4 cw:-mt-3":
                $design === "current" && (isTitleInContextZone || isBesideContent)
            })}
          >
            <SocialPostActions node={$node} look="boxed" />
          </div>
        {/if}
      {:else if $design === "cards"}
        {#snippet link(look: "row" | "card" | "field" | "pills")}
          <div class="w-full"><WebNodeUrlSegment {url} {look} /></div>
        {/snippet}
        {#snippet rowLink()}{@render link("row")}{/snippet}
        {#snippet cardLink()}{@render link("card")}{/snippet}
        {#snippet fieldLink()}{@render link("field")}{/snippet}
        {#snippet pillLink()}{@render link("pills")}{/snippet}
        <Variants
          slot="panel-link-row"
          variants={{
            row: { snippet: rowLink },
            card: { snippet: cardLink },
            field: { snippet: fieldLink },
            pills: { snippet: pillLink }
          }}
          descriptions={{
            row: "Today's divider row, the boxed look, for comparison",
            card: "After Telescope: a rounded card with the domain over the path, a copy icon and an Open button",
            field: "After Frame.io: the link in a filled field with copy and open icons inside it",
            pills: "After Cosmos: the domain as a text line over Visit site and Copy link pills"
          }}
          default="card"
        />
      {:else}
        <div class="w-full"><WebNodeUrlSegment {url} /></div>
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
