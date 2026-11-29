<svelte:options runes={true} />

<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import ResourcePageSkeleton from "@21n/ui/elements/feedback/animations/ResourcePageSkeleton.svelte";
  import { ActiveObjectiveStore } from "@nucleum/features/focus/goals/goal.store";
  import ObjectiveInfoPanel from "@nucleum/features/focus/goals/info/GoalInfoPanel.svelte";
  import ObjectiveTasks from "@nucleum/features/focus/goals/tasks/GoalTasks.svelte";
  import OverviewSection from "@nucleum/features/records/overview/OverviewSection.svelte";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";

  let {
    id,
    onClose,
    onOpenPage
  }: {
    /** The peeked sub-objective. */
    id: string;
    onClose: () => void;
    /** Opens the sub-objective on its own page. */
    onOpenPage: (event: MouseEvent) => void;
  } = $props();

  const objective = $derived(ActiveObjectiveStore.resolve(id));
  let isReady = $state(false);

  $effect(() => ActiveObjectiveStore.retain(id));
  $effect(() => {
    const store = objective;
    isReady = false;
    store
      .init(undefined, { panel: ResourcePanelType.OVERVIEW })
      .then(() => store.afterInit())
      .finally(() => {
        if (store === objective) isReady = true;
      });
  });

  const isActiveResource = $derived(
    !$objective?.isArchived &&
      $objective?.trashedAt == null &&
      !$objective?.isAncestorInactive
  );
</script>

<div class="flex flex-col gap-4 w-full" data-testid="sub-objective-peek">
  <div class="flex items-center gap-2 min-w-0">
    <Text
      content={$objective?.label || "Untitled"}
      style={TextStyle.PANEL_HEADING_SMALL}
      width="truncate min-w-0 flex-1 userdata"
      isPreventProperCasing={true}
    />
    <Button
      label="Open page"
      icon="proceed"
      size={Size.sm}
      style={ButtonStyle.OUTLINED}
      testId="sub-objective-peek-open"
      onclick={(event) => {
        if (event) onOpenPage(event);
      }}
    />
    <Button
      icon="cross"
      tooltip="Close"
      ariaLabel="Close"
      size={Size.sm}
      style={ButtonStyle.PLAIN}
      testId="sub-objective-peek-close"
      onclick={() => onClose()}
    />
  </div>
  {#if !isReady || !$objective}
    <ResourcePageSkeleton shape="list" testId="sub-objective-peek-loading" />
  {:else}
    {#key id}
      <ObjectiveInfoPanel {objective} isPropertiesPinnedOnly={false} />
      <OverviewSection title="Tasks" testId="sub-objective-peek-tasks">
        <ObjectiveTasks id={id} {isActiveResource} />
      </OverviewSection>
    {/key}
  {/if}
</div>
