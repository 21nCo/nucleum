<script lang="ts">
  import { isInPlaceResource } from "@nucleum/shared-state/resources/in-place-resource";
  import { type IActiveObjectiveStore } from "@nucleum/features/focus/goals/goal.store";
  import ObjectiveCollectionsRow from "@nucleum/features/focus/goals/GoalCollectionsRow.svelte";
  import ObjectiveTitleRow from "@nucleum/features/focus/goals/info/GoalTitleRow.svelte";
  import { SubObjectivesLayout } from "@nucleum/features/focus/goals/goal.type";
  import { cn } from "@21n/ui/environment/presentation";
  import type { AccessMode } from "@nucleum/datafn/resource.type";
  import { type IInlineStatus } from "@nucleum/shared-state/notifications/notification.type";
  import SubObjectivesPanel from "@nucleum/features/focus/goals/sub/SubGoalsPanel.svelte";
  import RecordStatusBanner from "@nucleum/features/records/RecordStatusBanner.svelte";
  import view from "@21n/ui/environment/view.store";
  import {
    contextZone,
    isResourceInContextZone
  } from "@nucleum/shell/topNav/contextZone/context-zone";

  let {
    objective,
    accessMode = undefined,
    isConstrainedWidth = false,
    status = $bindable()
  }: {
    objective: IActiveObjectiveStore;
    /** Mode this view of the objective is open in; views share one store. */
    accessMode?: AccessMode;
    isConstrainedWidth?: boolean;
    status?: IInlineStatus | undefined;
  } = $props();

  const isContextZoneHosted = contextZone.isHosted;
  /** The top bar shows the title, collections and type for this objective. */
  /** Shown inside another page, such as an item opened in a space. */
  const isInPlaceView = isInPlaceResource();
  const isTitleInContextZone = $derived(
    isResourceInContextZone(
      $isContextZoneHosted,
      $view,
      accessMode,
      isInPlaceView
    )
  );
</script>

<div
  class={cn("relative flex flex-col gap-6 h-full", {
    "rounded-md p-3": isConstrainedWidth
  })}
>
  {#if !isTitleInContextZone || $objective.isInEditMode}
    <div class="flex flex-col gap-2 px-3 pt-3 w-full h-fit">
      {#if !isConstrainedWidth}
        <ObjectiveTitleRow {objective} {accessMode} bind:status />
      {/if}
      <div class="flex flex-col gap-1">
        {#if isConstrainedWidth}
          <span class="text-b2 text-fgs3">Collections</span>
        {/if}
        {#if !$objective.isInEditMode && !isTitleInContextZone}
          <ObjectiveCollectionsRow {objective} />
        {/if}
      </div>
      <RecordStatusBanner resource={objective} />
    </div>
  {:else}
    <!-- The top bar holds the title and collections; only the banner stays. -->
    <div class="px-3 pt-3 empty:hidden"><RecordStatusBanner resource={objective} /></div>
  {/if}
  <div
    class={cn({
      "px-3": $objective.subObjectivesLayout === SubObjectivesLayout.STEPS,
      // Without the header above, keep the layout switcher off the top edge.
      "pt-3": isTitleInContextZone && !$objective.isInEditMode
    })}
  >
    <SubObjectivesPanel {objective} />
  </div>
</div>
