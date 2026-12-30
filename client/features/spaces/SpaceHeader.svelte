<script lang="ts">
  import { untrack } from "svelte";
  import { fromAction } from "svelte/attachments";
  import { get } from "svelte/store";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import { tooltip } from "@21n/ui/actions/popover.action";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { elementControlShape } from "@21n/ui/environment/control-shape";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { SpaceView } from "@nucleum/features/spaces/space.type";
  import type { ActiveSpaceStore } from "@nucleum/features/spaces/space.store";

  let {
    store,
    titleStore = undefined,
    parentLabel = undefined,
    view,
    isPinned = false,
    isCompact = false,
    onBack = undefined,
    onTogglePin,
    onViewChange
  }: {
    store: ActiveSpaceStore;
    /**
     * Space the compact rename input edits: the space the context zone names,
     * which is the root space while a sub space is focused. Defaults to `store`.
     */
    titleStore?: ActiveSpaceStore;
    /** Name of the space one level up; shows the back button when set. */
    parentLabel?: string;
    /** Layout shown for this space; inside a focus chain it comes from the root space. */
    view: SpaceView;
    isPinned?: boolean;
    /**
     * Leaves the name, the view switcher and pinning to the top bar context
     * zone; keeps the item tools and the name input while renaming.
     */
    isCompact?: boolean;
    onBack?: () => void;
    onTogglePin: () => void;
    onViewChange: (view: SpaceView) => void;
  } = $props();

  const views = [
    { value: SpaceView.SIDENAV, label: "Side nav", icon: "sidebar" },
    { value: SpaceView.WALL, label: "Wall", icon: "widget" }
  ];

  const renameTooltip = {
    text: "Rename",
    isPerPointer: true,
    direction: Placement.Bottom
  };

  let titleInput = $state<TextInput>();
  let draftTitle = $state("");
  const space = $derived($store);
  const editedStore = $derived(
    isCompact && titleStore && !$store?.isTitleEditing ? titleStore : store
  );
  const editedSpace = $derived($editedStore);
  const title = $derived(space?.label || "Untitled space");
  /** The framed app styles draw the side nav one shade above the page. */
  const parentBgIndex = $derived(
    view === SpaceView.SIDENAV && $elementControlShape.isFramed ? 2 : 1
  );
  const isEditMode = $derived(Boolean(space?.isInEditMode));
  const isTitleEditing = $derived(Boolean(editedSpace?.isTitleEditing));
  const isFocusedTitleEditing = $derived(
    isTitleEditing && editedStore === store
  );

  let draftTarget: ActiveSpaceStore | undefined;
  let isDraftFresh = false;

  /**
   * Keeps the draft of a rename in this header. A compact header shows no
   * name field: the top bar renames the space and saves it itself, so no
   * draft is kept that could write an older name back afterwards. A draft
   * typed here before the header turned compact is saved, not dropped.
   */
  $effect(() => {
    const target = editedStore;
    const isEditing = isTitleEditing;
    const isDraftShown = !isCompact;
    untrack(() => {
      if (!isDraftShown) {
        if (draftTarget) commitDraft(draftTarget);
        draftTarget = undefined;
        return;
      }
      if (draftTarget && draftTarget !== target) commitDraft(draftTarget);
      if (!isEditing) {
        draftTarget = undefined;
        return;
      }
      if (draftTarget === target) return;
      draftTarget = target;
      draftTitle = get(target)?.label ?? "";
      isDraftFresh = true;
    });
  });

  $effect(() => {
    if (!isTitleEditing || !titleInput) return;
    if (isDraftFresh) void titleInput.select();
    else void titleInput.focus();
    isDraftFresh = false;
  });

  function commitDraft(target: ActiveSpaceStore) {
    const trimmed = draftTitle.trim();
    target.setTitleEditing(false);
    if (trimmed !== (get(target)?.label ?? "")) target.updateLabel(trimmed);
  }

  /** Saves as the field loses focus, before the press that took it acts. */
  function saveTitle() {
    if (!isTitleEditing) return;
    commitDraft(editedStore);
  }

  function onTitleKeydown({
    detail: { event }
  }: CustomEvent<{ event: KeyboardEvent }>) {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      saveTitle();
    } else if (event.key === "Escape") {
      event.preventDefault();
      draftTarget = undefined;
      editedStore.setTitleEditing(false);
    }
  }
</script>

{#snippet editButton()}
  {#if !isEditMode}
    <Button
      icon="edit"
      size={Size.sm}
      style={ButtonStyle.GHOST}
      isSquare={true}
      {parentBgIndex}
      tooltip="Edit items"
      ariaLabel="Edit items"
      testId="space-edit"
      onclick={() => store.setEditMode(true)}
    />
  {/if}
{/snippet}

{#if isCompact}
  <header
    class="flex flex-col gap-2 px-3 pt-2 w-full"
    data-testid="space-header"
  >
    <div class="flex items-center gap-1 min-w-0">
      {#if onBack && parentLabel !== undefined}
        <Button
          icon="chevron-left"
          size={Size.sm}
          style={ButtonStyle.GHOST}
          isSquare={true}
          {parentBgIndex}
          ariaLabel={`Back to ${parentLabel || "Untitled space"}`}
          tooltip={`Back to ${parentLabel || "Untitled space"}`}
          testId="space-back"
          onclick={onBack}
        />
        <UnstyledButton
          type="button"
          class="flex-1 min-w-0 truncate px-1 text-left text-b2 font-medium text-fgs1"
          aria-label={`Rename ${title}`}
          data-testid="space-focused-title"
          onclick={() => store.setTitleEditing(true)}
          {@attach fromAction(tooltip, () => renameTooltip)}
          >{title}</UnstyledButton
        >
      {:else}
        <span class="flex-1 px-1 text-b3 text-fgs3">Items</span>
      {/if}
      {@render editButton()}
    </div>
  </header>
{:else}
  <header
    class="flex flex-col gap-2 px-3 pt-3 w-full"
    data-testid="space-header"
  >
    {#if onBack && parentLabel !== undefined}
      <UnstyledButton
        type="button"
        class="flex items-center gap-1 self-start max-w-full px-1 py-0.5 rounded-md text-b3 text-fgs2 hover:bg-bgs2-striped"
        aria-label={`Back to ${parentLabel || "Untitled space"}`}
        data-testid="space-back"
        onclick={onBack}
      >
        <Icon icon="chevron-left" size={Size.sm} class="stroke-fgs2" />
        <span class="truncate">{parentLabel || "Untitled space"}</span>
      </UnstyledButton>
    {/if}
    <div class="flex items-center gap-2 min-w-0">
      {#if space?.avatar}
        <AvatarRenderer avatar={space.avatar} size={Size.md} />
      {/if}
      {#if isTitleEditing}
        <div
          class="flex-1 min-w-0 text-h4 font-semibold"
          onfocusout={saveTitle}
        >
          <TextInput
            bind:this={titleInput}
            bind:value={draftTitle}
            height="h-9"
            placeholder="Untitled space"
            ariaLabel="Space name"
            testId="space-title-input"
            isPreventKeyboardToolbar={true}
            isPlainContainer={true}
            onKeydown={onTitleKeydown}
          />
        </div>
      {:else}
        <UnstyledButton
          type="button"
          class={cn(
            "flex-1 min-w-0 px-1 rounded-md text-left text-h4 font-semibold truncate hover:bg-bgs2-striped",
            { "text-fgs3": !space?.label }
          )}
          aria-label={`Rename ${title}`}
          data-testid="space-title"
          onclick={() => store.setTitleEditing(true)}
          {@attach fromAction(tooltip, () => renameTooltip)}
        >
          {title}
        </UnstyledButton>
      {/if}
    </div>
    <div class="flex items-center gap-1">
      <div
        class="flex items-center p-0.5 rounded-md app-rounded:rounded-full bg-bgs2"
        role="group"
        aria-label="Space view"
      >
        {#each views as option (option.value)}
          <UnstyledButton
            type="button"
            class={cn(
              "flex items-center gap-1 px-2 py-1 rounded-sm app-rounded:rounded-full text-b3",
              {
                "bg-bgs1 text-fgs1 shadow-xs": view === option.value,
                "text-fgs2 hover:text-fgs1": view !== option.value
              }
            )}
            aria-pressed={view === option.value}
            data-testid={`space-view-${option.value}`}
            onclick={() => onViewChange(option.value)}
          >
            <Icon icon={option.icon} size={Size.sm} class="stroke-current" />
            {option.label}
          </UnstyledButton>
        {/each}
      </div>
      <span class="flex-1"></span>
      <Button
        icon={isPinned ? "unpin" : "pin"}
        size={Size.sm}
        style={ButtonStyle.GHOST}
        isSquare={true}
        {parentBgIndex}
        ariaPressed={isPinned}
        ariaLabel="Pin to app menu"
        tooltip={isPinned ? "Unpin from app menu" : "Pin to app menu"}
        testId="space-pin"
        onclick={onTogglePin}
      />
      {@render editButton()}
    </div>
  </header>
{/if}
