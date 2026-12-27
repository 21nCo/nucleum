<script lang="ts">
  import { untrack } from "svelte";
  import { fromAction } from "svelte/attachments";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { tooltip } from "@21n/ui/actions/popover.action";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import SpaceWallGroup from "@nucleum/features/spaces/wall/SpaceWallGroup.svelte";
  import SpaceWallGrid from "@nucleum/features/spaces/wall/SpaceWallGrid.svelte";
  import type { ISpaceWallContext } from "@nucleum/features/spaces/wall/space-wall.type";
  import {
    countWallGroupResources,
    type ISpaceWallGroup
  } from "@nucleum/features/spaces/wall/space-wall.utils";

  let {
    group,
    depth = 0,
    wall
  }: {
    group: ISpaceWallGroup;
    depth?: number;
    wall: ISpaceWallContext;
  } = $props();

  const sectionHintId = $props.id();
  let editLabel = $state("");
  let renameInput = $state<TextInput>();

  const section = $derived(group.section);
  const label = $derived(section.label || "Untitled section");
  const count = $derived(countWallGroupResources(group));
  const isEmpty = $derived(
    group.resources.length === 0 && group.groups.length === 0
  );
  const isEditing = $derived(
    wall.isEditMode && wall.editingSectionId === section.id
  );
  const isAddTarget = $derived(
    wall.isEditMode && wall.targetSectionId === section.id
  );

  const sectionHint = $derived(
    isAddTarget ? "Adding new items here" : "Add new items here"
  );

  $effect(() => {
    if (isEditing) {
      editLabel = untrack(() => section.label);
      void renameInput?.select();
    }
  });

  /** Saves as the field loses focus, before the press that took it acts. */
  function saveLabel() {
    if (!isEditing) return;
    const trimmed = editLabel.trim();
    if (trimmed && trimmed !== section.label)
      wall.onRename(section.id, trimmed);
    else wall.onCancelEdit();
  }

  function onRenameKeydown({
    detail: { event }
  }: CustomEvent<{ event: KeyboardEvent }>) {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      saveLabel();
    } else if (event.key === "Escape") {
      event.preventDefault();
      wall.onCancelEdit();
    }
  }
</script>

<section
  class={cn("flex flex-col gap-3 min-w-0", {
    "pl-4 border-l-2 border-brs3": depth > 0
  })}
  aria-label={label}
  data-id={section.id}
  data-testid="space-wall-section"
  data-depth={depth}
>
  <div
    class={cn("flex items-center gap-2 min-w-0 rounded-md", {
      "bg-bgs2 px-2 py-1 -mx-2": isAddTarget
    })}
  >
    {#if section.avatar}
      <AvatarRenderer avatar={section.avatar} size={Size.sm} />
    {/if}
    {#if isEditing}
      <div class="flex-1 min-w-0 max-w-sm" onfocusout={saveLabel}>
        <TextInput
          bind:this={renameInput}
          bind:value={editLabel}
          fieldSize={Size.sm}
          ariaLabel="Section name"
          isPreventKeyboardToolbar={true}
          isPlainContainer={true}
          onKeydown={onRenameKeydown}
        />
      </div>
    {:else if wall.isEditMode}
      <h3 class="flex min-w-0">
        <UnstyledButton
          type="button"
          class={cn(
            "min-w-0 px-1 -mx-1 rounded-md text-left truncate hover:bg-bgs2-striped",
            {
              "text-h4 font-semibold": depth === 0,
              "text-b1 font-medium": depth > 0
            }
          )}
          aria-pressed={isAddTarget}
          aria-describedby={sectionHintId}
          {@attach fromAction(tooltip, () => ({
            text: sectionHint,
            isPerPointer: true,
            direction: Placement.Bottom
          }))}
          data-testid="space-wall-section-title"
          onclick={() => wall.onSelectSection(section.id)}
        >
          {label}
        </UnstyledButton>
        <span id={sectionHintId} hidden>{sectionHint}</span>
      </h3>
    {:else}
      <h3
        class={cn("min-w-0 truncate", {
          "text-h4 font-semibold": depth === 0,
          "text-b1 font-medium": depth > 0
        })}
        data-testid="space-wall-section-title"
      >
        {label}
      </h3>
    {/if}
    {#if count > 0 && !isEditing}
      <span class="shrink-0 text-b3 text-fgs3">{count}</span>
    {/if}
    {#if wall.isEditMode && !isEditing}
      <div class="flex shrink-0 items-center ml-auto">
        <Button
          icon="plus"
          size={Size.sm}
          style={ButtonStyle.GHOST}
          isSquare={true}
          parentBgIndex={isAddTarget ? 2 : 1}
          tooltip="Add section inside"
          ariaLabel={`Add section inside ${label}`}
          onclick={() => wall.onAddSection(section.id)}
        />
        <Button
          icon="edit"
          size={Size.sm}
          style={ButtonStyle.GHOST}
          isSquare={true}
          parentBgIndex={isAddTarget ? 2 : 1}
          tooltip="Rename"
          ariaLabel={`Rename ${label}`}
          onclick={() => wall.onStartEdit(section.id)}
        />
        <Button
          size={Size.sm}
          style={ButtonStyle.GHOST}
          isSquare={true}
          parentBgIndex={isAddTarget ? 2 : 1}
          tooltip="Delete section"
          ariaLabel={`Delete ${label}`}
          onclick={() => wall.onDelete(section, label)}
        >
          <Icon icon="trash" size={Size.sm} class="stroke-ars1" />
        </Button>
      </div>
    {/if}
  </div>
  {#if isEmpty}
    <p class="text-b3 text-fgs3" data-testid="space-wall-empty-section">
      Empty section
    </p>
  {/if}
  {#if group.resources.length > 0}
    <SpaceWallGrid items={group.resources} {wall} />
  {/if}
  {#each group.groups as child (child.section.id)}
    <SpaceWallGroup group={child} depth={depth + 1} {wall} />
  {/each}
</section>
