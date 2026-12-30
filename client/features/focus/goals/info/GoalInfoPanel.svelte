<script lang="ts">
  import { onDestroy } from "svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";
  import { createCopyEditDraft } from "@nucleum/features/records/resource.actions";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import type { IMarkdown } from "@nucleum/features/memory/markdown/md.type";

  import { type IActiveObjectiveStore } from "@nucleum/features/focus/goals/goal.store";
  import ObjectiveCollectionsRow from "@nucleum/features/focus/goals/GoalCollectionsRow.svelte";
  import Markdown from "@nucleum/features/memory/markdown/Markdown.svelte";

  import ObjectiveStatusSwitcher from "@nucleum/features/focus/goals/status/GoalStatusSwitcher.svelte";
  import {
    ObjectiveStatus,
    ObjectiveType,
    type ObjectiveStatusValue
  } from "@nucleum/features/focus/goals/goal.type";
  import { cn } from "@21n/ui/environment/presentation";
  import OverviewSection from "@nucleum/features/records/overview/OverviewSection.svelte";
  import DetailList from "@nucleum/features/records/overview/DetailList.svelte";
  import { useRightPanelDesign } from "@nucleum/features/records/right-panel-design.svelte";
  import TimelineCard from "@nucleum/features/focus/goals/info/TimelineCard.svelte";
  import {
    activeSession,
    currentFocusItem
  } from "@nucleum/features/focus/session.store";
  import { isEmptyMd } from "@nucleum/features/memory/markdown/markdown.utils";
  import ObjectiveInfoEditControl from "@nucleum/features/focus/goals/info/GoalInfoEditControl.svelte";

  import { formatDatetime } from "@21n/shared-utils/datetime/date-formatting";
  import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
  import PropertiesPane from "@nucleum/features/collections/properties/PropertiesPane.svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { SessionUIContext } from "@nucleum/features/focus/session.type";
  import ControlBar from "@nucleum/features/focus/elements/controls/ControlBar.svelte";
  import FocusPlayerTimeText from "@nucleum/features/focus/player/FocusPlayerTimeText.svelte";
  import InlineInfoBanner from "@21n/ui/elements/text/InlineInfoBanner.svelte";
  import InlineFeedbackText from "@nucleum/shell/notifications/InlineFeedbackText.svelte";
  import {
    AlertType,
    type IInlineStatus
  } from "@nucleum/shared-state/notifications/notification.type";

  import { PointronAction } from "@nucleum/client/config/focus-action.enum";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";

  let {
    objective,
    isConstrainedWidth = false,
    isCollectionsInTopBar = false,
    isPropertiesPinnedOnly = true,
    status = $bindable()
  }: {
    objective: IActiveObjectiveStore;
    isConstrainedWidth?: boolean;
    /**
     * Whether the top bar holds this objective's title, where its collections
     * show beside it, so the panel leaves its own row out.
     */
    isCollectionsInTopBar?: boolean;
    /**
     * Shows only pinned properties with a "See all" that switches the
     * objective to its Properties view. A host that doesn't render that view,
     * such as a sub-objective peek, sets false to list every property here.
     */
    isPropertiesPinnedOnly?: boolean;
    status?: IInlineStatus | undefined;
  } = $props();
  const isCollectionsRowShown = $derived(
    isConstrainedWidth && !isCollectionsInTopBar
  );

  async function handleStatusChange(e: CustomEvent<ObjectiveStatusValue>) {
    try {
      await objective.modify({ status: e.detail });
    } catch {
      toasts.error("Couldn't save objective status");
    }
  }
  const isCurrentlyFocusing = $derived(
    activeSession.isCurrentFocusItem(objective.id, $currentFocusItem)
  );

  let descriptionSave = 0;
  const descriptionDraft = createCopyEditDraft(() => objective.id, saveDescription, 1000);
  onDestroy(descriptionDraft.dispose);

  async function saveDescription({ description, save }: { description: IMarkdown; save: number }) {
    try {
      await objective.modify({ description });
      if (save === descriptionSave) status = { message: "Description saved", type: AlertType.SUCCESS };
    } catch (error) {
      if (save === descriptionSave) status = { message: "Couldn't save description", type: AlertType.ERROR };
      throw error;
    }
  }

  function onDescriptionChange(e: CustomEvent) {
    const description = e.detail?.md;
    if (!description) return;
    status = { message: "Saving...", type: AlertType.PROGRESS };
    descriptionDraft.schedule({ description, save: ++descriptionSave });
  }
  /** The right panel design the info column follows at a wide width. */
  const design = useRightPanelDesign();
</script>

<div
  class={cn("relative flex flex-col", {
    "gap-6": $design === "current",
    "gap-3": $design === "cards",
    "rounded-md p-3": isConstrainedWidth,
    "pt-3": $objective.isInEditMode
  })}
>
  {#if ($objective.description && !isEmptyMd($objective.description.blocks)) || $objective.isInEditMode}
    <div>
      {#if $objective.isInEditMode}
        <span class="text-b2 text-fgs3">Description</span>
      {/if}
      <div
        class="flex flex-col gap-2 p-2 bg-bgs2 rounded-md overflow-auto userdata"
      >
        <Markdown
          md={$objective.description}
          params={{
            placeholder: "Type...",
            isPreventFocusOnLoad: true
          }}
          onChange={onDescriptionChange}
        />
      </div>
    </div>
  {/if}
  {#if $objective.isInEditMode || isCollectionsRowShown}
    <div class="flex flex-col gap-2">
      <div class="flex flex-col gap-1">
        {#if isCollectionsRowShown}
          <span class="text-b2 text-fgs3">Collections</span>
        {/if}
        {#if $objective.isInEditMode}
          <div class="grid grid-cols-2 gap-2 h-20 my-4">
            <ObjectiveInfoEditControl {objective} control="color" bind:status />
            <ObjectiveInfoEditControl {objective} control="type" bind:status />
          </div>
        {:else if isCollectionsRowShown}
          <ObjectiveCollectionsRow {objective} />
        {/if}
      </div>
    </div>
  {/if}
  {#if isCurrentlyFocusing}
    <UnstyledButton
      class="flex items-center w-full justify-between gap-4 border border-brs3 p-3 rounded-md hover:bg-bgs2"
      onclick={() => {
        requireCommandHost().runAction(PointronAction.FOCUS);
      }}
    >
      <FocusPlayerTimeText context={SessionUIContext.OBJECTIVE_PAGE} />
      <ControlBar context={SessionUIContext.PIP} />
    </UnstyledButton>
  {/if}
  {#if !$objective.isInEditMode}
    {#if $design === "current"}
      <div class="flex flex-col gap-1">
        <span class="text-b2 text-fgs3">Status</span>
        <ObjectiveStatusSwitcher
          status={$objective.status}
          onChange={handleStatusChange}
        />
      </div>
    {:else}
      <OverviewSection title="Status" testId="objective-info-status">
        <ObjectiveStatusSwitcher
          status={$objective.status}
          onChange={handleStatusChange}
        />
      </OverviewSection>
    {/if}
    {#if $objective.status === ObjectiveStatus.COMPLETED}
      <InlineInfoBanner
        icon="check-circle"
        isIconFilled={true}
        content="This objective is marked as completed. It will not appear in focus items search results."
      />
    {/if}
  {/if}
  {#if $objective.type === ObjectiveType.DEFINITE}
    <TimelineCard {objective} />
  {/if}
  {#if $objective.types && $objective.types.length > 0}
    <PropertiesPane
      item={objective}
      resource={Resource.objective}
      parentBgIndex={isConstrainedWidth ? 1 : 2}
      isPinnedOnly={isPropertiesPinnedOnly}
      onShowAll={isPropertiesPinnedOnly
        ? () => objective.switchPanel(ResourcePanelType.PROPERTIES)
        : undefined}
    />
  {/if}
  <InlineFeedbackText bind:feedback={status} />
  {#if $objective.createdAt}
    {#if $design === "current"}
      <div class="text-fgs3 text-b3 mx-auto mt-auto userdata">
        Created: {formatDatetime($userPreferences, $objective.createdAt)}
      </div>
    {:else}
      <OverviewSection title="Details" testId="objective-info-details">
        <DetailList
          class="userdata"
          details={[
            { label: "Created", value: new Date($objective.createdAt).toISOString() },
            ...($objective.updatedAt
              ? [{ label: "Updated", value: new Date($objective.updatedAt).toISOString() }]
              : [])
          ]}
        />
      </OverviewSection>
    {/if}
  {/if}
</div>
