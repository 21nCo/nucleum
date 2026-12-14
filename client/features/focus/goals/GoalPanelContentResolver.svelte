<script lang="ts">
  import { getPanelRailHost } from "@nucleum/features/records/panel-rail-host.svelte";
  import type { IActiveObjectiveStore } from "./goal.store";
  import ObjectiveInfoPanel from "./info/GoalInfoPanel.svelte";
  import SubObjectivesPanel from "./sub/SubGoalsPanel.svelte";
  import ObjectiveHistory from "./history/GoalHistory.svelte";
  import ObjectiveTasks from "./tasks/GoalTasks.svelte";
  import ObjectiveAnalytics from "./GoalAnalytics.svelte";
  import PropertiesPane from "@nucleum/features/collections/properties/PropertiesPane.svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import type { IInlineStatus } from "@nucleum/shared-state/notifications/notification.type";
  import SubObjectivePeek from "./sub/SubGoalPeek.svelte";
  import { getSubObjectivePeek } from "./sub/sub-objective-peek";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { resolveInPlaceResourceOpen } from "@nucleum/shared-state/resources/in-place-resource";

  let {
    objective,
    isConstrainedWidth = false,
    isThreeColumned = false,
    isCollectionsInTopBar = false,
    status = $bindable()
  }: {
    objective: IActiveObjectiveStore;
    isConstrainedWidth?: boolean;
    isThreeColumned?: boolean;
    /** Whether the top bar holds the objective's title and collections. */
    isCollectionsInTopBar?: boolean;
    status?: IInlineStatus | undefined;
  } = $props();

  const panelRailHost = getPanelRailHost();
  /** At a constrained width the sub-objectives panel is hidden, so the rail sits here at the body's right edge. */
  const panelRail = $derived(
    isConstrainedWidth && panelRailHost?.placement !== "top"
      ? panelRailHost?.rail
      : undefined
  );

  const objectivePanel = $derived($objective?.panel);
  const objectiveId = $derived($objective?.id);
  /** The three-column overview keeps its tasks while the side panel shows full properties. */
  const isOverviewLayout = $derived(
    objectivePanel === ResourcePanelType.OVERVIEW ||
      (isThreeColumned && objectivePanel === ResourcePanelType.PROPERTIES)
  );
  const peek = getSubObjectivePeek();
  const peekedId = peek?.peekedId;
  /** Set when the objective shows inside a space, which opens records in place. */
  const openInPlace = resolveInPlaceResourceOpen();

  function openPeekedPage(event: MouseEvent, id: string) {
    if (openInPlace && !navigation.determineClickAccessMode(event)) {
      openInPlace(id);
      return;
    }
    navigation.resourceClickHandler(event, id as never, {
      replaceId: $objective.id
    });
  }

  const isActiveResource = $derived(
    !$objective?.isArchived &&
      $objective?.trashedAt == null &&
      !$objective?.isAncestorInactive
  );
</script>

<div class="cw:w-full h-full transition-all flex">
  {#if isOverviewLayout}
    <div class="flex flex-col min-w-96 grow gap-4 p-2 h-full">
      {#if objectiveId}
        <ObjectiveTasks id={objectiveId} {isActiveResource} />
      {/if}
    </div>
  {:else}
    <div class="cw:p-0 p-4 grow cw:w-full">
      {#if objectivePanel === ResourcePanelType.DEFAULT}
        <ObjectiveInfoPanel
          {objective}
          {isConstrainedWidth}
          {isCollectionsInTopBar}
          bind:status
        />
      {:else if objectivePanel === ResourcePanelType.SUB}
        <SubObjectivesPanel {objective} {isActiveResource} />
      {:else if objectivePanel === ResourcePanelType.ACTIVITY}
        <ObjectiveHistory {objective} />
      {:else if objectivePanel === ResourcePanelType.TASKS}
        {#if objectiveId}
          <ObjectiveTasks id={objectiveId} {isActiveResource} />
        {/if}
      {:else if objectivePanel === ResourcePanelType.ANALYTICS}
        {#if objectiveId}
          <ObjectiveAnalytics id={objectiveId} />
        {/if}
      {:else if objectivePanel === ResourcePanelType.PROPERTIES}
        <div class="flex w-full justify-center">
          <div class="w-96">
            <PropertiesPane item={objective} resource={Resource.objective} />
          </div>
        </div>
      {/if}
    </div>
  {/if}
  {#if panelRail}
    <div class="flex shrink-0 h-full">
      {@render panelRail()}
    </div>
  {/if}
  {#if isThreeColumned && isOverviewLayout}
    <div
      class="flex flex-col bg-bgs2 border-l border-brs2 min-w-96 w-96 p-4 overflow-y-auto"
      data-testid="objective-side-panel"
    >
      {#if objectivePanel === ResourcePanelType.PROPERTIES}
        <div class="flex flex-col gap-4 h-full">
          <div class="flex items-center justify-between gap-2">
            <Text content="Properties" style={TextStyle.PANEL_HEADING_SMALL} />
            <Button
              icon="x-circle"
              tooltip="Close"
              ariaLabel="Close"
              size={Size.sm}
              style={ButtonStyle.PLAIN}
              onclick={() => objective.switchPanel(ResourcePanelType.OVERVIEW)}
            />
          </div>
          <PropertiesPane item={objective} resource={Resource.objective} />
        </div>
      {:else if peekedId && $peekedId}
        <SubObjectivePeek
          id={$peekedId}
          onClose={() => peek?.close()}
          onOpenPage={(event) => {
            const id = $peekedId;
            if (!id) return;
            peek?.close();
            openPeekedPage(event, id);
          }}
        />
      {:else}
        <ObjectiveInfoPanel {objective} />
      {/if}
    </div>
  {/if}
</div>
