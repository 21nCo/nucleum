<script lang="ts">
  import { isInPlaceResource } from "@nucleum/shared-state/resources/in-place-resource";
  import { mount } from "@21n/ui/actions/mount.action";
  import { type IActiveObjectiveStore } from "@nucleum/features/focus/goals/goal.store";
  import Breadcrumbs from "@nucleum/shell/navigation/components/AppBreadcrumbs.svelte";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import RecordStarStatusFeedback from "@nucleum/features/records/RecordStarStatusFeedback.svelte";
  import { AlertType, type IInlineStatus } from "@nucleum/shared-state/notifications/notification.type";
  import ResourceInlineCloseButton from "@nucleum/shell/navigation/components/ResourceInlineCloseButton.svelte";
  import { registerTitleRenamer } from "@nucleum/features/records/title-rename";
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
  let labelEditVal = $state($objective.label);
  let inputRef = $state<TextInput | undefined>(undefined);

  const objectiveId = $derived($objective.id);
  const isFieldOpen = $derived(
    !isTitleInContextZone && !!$objective.isInEditMode
  );

  /** While the field is open, the menu's Rename returns to it. */
  $effect(() => {
    if (!isFieldOpen || !objectiveId) return;
    return registerTitleRenamer(objectiveId, () => void inputRef?.focus());
  });

  function resolveBreadcrumbs() {
    if (!$objective.parent) return [];
    const parentItems = $objective.parent?.map((p) => ({
      label: p.label ?? "",
      resourceId: p.id?.toString()
    }));
    if (parentItems && parentItems.length > 0) {
      parentItems.push({
        label: $objective.label ?? "",
        resourceId: $objective.id?.toString()
      });
    }
    return parentItems;
  }

  /** Saves the name while typing; a change reported after the field closed is stale. */
  async function handleLabelChange(e: CustomEvent<string>) {
    if (!$objective.isInEditMode) return;
    status = {
      message: "Saving...",
      type: AlertType.PROGRESS
    };
    try {
      await objective.modify({
        label: e.detail
      });
    } catch {
      status = {
        message: "Failed to save objective name",
        type: AlertType.ERROR
      };
      return;
    }
    status = {
      message: "Objective name saved",
      type: AlertType.SUCCESS
    };
  }

  async function handleLabelSave(nextLabel: string | undefined) {
    $objective.label = nextLabel;
    await objective.modify({
      label: nextLabel
    });
    labelEditVal = "";
    objective.toggleEditMode(false);
  }
</script>

{#if !isTitleInContextZone}
<div
  class={cn("flex flex-col items-center gap-1 userdata", {
    "px-3 lp:px-6 pt-2": isConstrainedWidth
  })}
>
  <!-- <Icon icon={resolveTaskTypeIcon($task.type)} class="text-fgs3" /> -->
  <div class="w-full flex items-center justify-between gap-1">
    <div class="flex flex-col flex-1 min-w-0">
      {#if !$objective.isInEditMode}
        <Breadcrumbs items={resolveBreadcrumbs()} />
      {/if}
      {#if $objective.isInEditMode}
        <div
          class="flex items-center gap-2 w-full"
          use:mount={() => {
            labelEditVal = $objective.label;
            inputRef?.focus();
          }}
        >
          <span class="flex-1">
            <TextInput
              bind:this={inputRef}
              bind:value={labelEditVal}
              placeholder="Enter objective name"
              testId="objective-name-input"
              width="w-full"
              parentBackgroundIndex={2}
              onDebouncedChange={handleLabelChange}
              onSave={(event) => handleLabelSave(event.detail?.value ?? labelEditVal)}
              onKeydown={({ detail }) => {
                if (detail.key !== "Enter" || detail.repeat || detail.isComposing) return;
                detail.preventDefault();
                detail.stopPropagation();
                void handleLabelSave(labelEditVal);
              }}
              onCancel={() => {
                objective.toggleEditMode(false);
                labelEditVal = "";
              }}
            />
          </span>
        </div>
      {:else}
        <button
          class="w-full"
          onclick={() => {
            objective.toggleEditMode(true);
            labelEditVal = $objective.label;
          }}
        >
          <div class="flex items-center gap-2 w-full">
            <h1 class="text-left text-h4 lp:text-h3 font-medium text-ccs1-fgs1">
              {$objective.label ? $objective.label : "Untitled"}
            </h1>
            <RecordStarStatusFeedback isStarred={$objective.isStarred} />
          </div>
        </button>
      {/if}
    </div>
    {#if isConstrainedWidth}
      <ResourceInlineCloseButton
        {accessMode}
        additionalAccessModes={[AccessMode.PAGE]}
        parentBgIndex={2}
        id={$objective.id}
      />
    {/if}
  </div>
</div>
{/if}
