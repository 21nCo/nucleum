<script lang="ts">
  import { tick, untrack } from "svelte";
  import { fromAction } from "svelte/attachments";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import { elementControlShape } from "@21n/ui/environment/control-shape";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { resolveResourceIcon } from "@nucleum/datafn/resource.utils";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import SpaceNavItem from "@nucleum/features/spaces/SpaceNavItem.svelte";
  import SpaceHeadingTree from "@nucleum/features/spaces/SpaceHeadingTree.svelte";
  import ContextMenu from "@21n/ui/elements/contextMenu/ContextMenu.svelte";
  import { popover, tooltip } from "@21n/ui/actions/popover.action";
  import { PopoverTriggerMethod } from "@21n/ui/actions/popover.type";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import {
    SpaceNavItemType,
    type ISpaceNavItem,
    type ISpacePageNavItem,
    type ISpaceResourceNavItem,
    type SpaceDropPosition
  } from "@nucleum/features/spaces/space.type";
  import type { ISpaceNavContext } from "@nucleum/features/spaces/space-nav.type";
  import {
    isSpaceItemBlocked,
    resolveSpaceItemStatus,
    resolveSpacePageStatus,
    resolveTargetLabel
  } from "@nucleum/features/spaces/space.utils";
  import {
    openSpacePage,
    resolveOpenableSpacePage
  } from "@nucleum/features/spaces/space-page";

  let {
    item,
    depth = 0,
    nav
  }: {
    item: ISpaceNavItem;
    depth?: number;
    nav: ISpaceNavContext;
  } = $props();

  let editLabel = $state("");
  let dropPosition = $state<SpaceDropPosition | null>(null);
  let renameInput = $state<TextInput>();

  const isSection = $derived(item.type === SpaceNavItemType.SECTION);
  const isDivider = $derived(item.type === SpaceNavItemType.DIVIDER);
  const resourceItem = $derived(
    item.type === SpaceNavItemType.RESOURCE
      ? (item as ISpaceResourceNavItem)
      : undefined
  );
  const pageItem = $derived(
    item.type === SpaceNavItemType.PAGE
      ? (item as ISpacePageNavItem)
      : undefined
  );
  const pageRoute = $derived(
    pageItem
      ? resolveOpenableSpacePage($appStore.actions, pageItem.path)
      : undefined
  );
  const target = $derived(
    resourceItem ? nav.targets[resourceItem.resourceId.toString()] : undefined
  );
  const isMarkdownPage = $derived(
    resourceItem?.resourceType === Resource.node &&
      target?.contentType === NodeType.NODULAR_MARKDOWN
  );
  const isSubSpace = $derived(resourceItem?.resourceType === Resource.space);
  const isExpanded = $derived(
    isSection ? !nav.collapsedIds.has(item.id) : nav.expandedIds.has(item.id)
  );
  /**
   * Sections rename from a double click and dividers from a click, in any
   * mode; other rows only in edit mode.
   */
  const isEditing = $derived(
    nav.editingItemId === item.id &&
      (nav.isEditMode || isDivider || isSection)
  );
  const isActive = $derived(nav.activeItemId === item.id);
  const isAddTarget = $derived(
    nav.isEditMode && isSection && nav.targetSectionId === item.id
  );
  /** Shade of the row: the side nav's own, or one up while it is marked. */
  const parentBgIndex = $derived(
    ($elementControlShape.isFramed ? 2 : 1) + (isActive || isAddTarget ? 1 : 0)
  );
  const label = $derived(
    isDivider
      ? item.label || "Divider"
      : isSection
      ? item.label || "Untitled section"
      : pageItem
        ? pageRoute?.label || item.label || pageItem.path
        : (target ? resolveTargetLabel(target) : undefined) ||
          item.label ||
          "Untitled"
  );
  const avatar = $derived(target?.avatar ?? item.avatar);
  const status = $derived(
    pageItem
      ? resolveSpacePageStatus(pageRoute)
      : resourceItem
        ? resolveSpaceItemStatus({
            item: resourceItem,
            product: nav.product,
            target,
            isTargetsLoaded: nav.isTargetsLoaded,
            loopIds: nav.loopIds
          })
        : undefined
  );
  const isUnavailable = $derived(isSpaceItemBlocked(status));
  /** Headings list only when turned on for this page in the space. */
  const isHeadingsShown = $derived(Boolean(resourceItem?.isHeadingsShown));
  const hasHeadings = $derived(
    isMarkdownPage && !isUnavailable && isHeadingsShown
  );

  /** The row's right-click menu: what this space shows for the item. */
  function resolveRowMenu() {
    const items = [];
    if (isMarkdownPage && resourceItem) {
      items.push({
        label: isHeadingsShown ? "Hide headings" : "Show headings",
        value: "headings",
        icon: "list",
        callback: async () =>
          nav.onUpdateItem(item.id, { isHeadingsShown: !isHeadingsShown })
      });
    }
    items.push({
      label: isSection
        ? "Delete section"
        : isDivider
          ? "Remove divider"
          : "Remove from space",
      value: "remove",
      icon: "trash",
      callback: async () => nav.onDelete(item, label)
    });
    return [{ group: "space", heading: "Space options", items }];
  }
  const isExpandable = $derived(
    (isSection && (item.children?.length ?? 0) > 0) || hasHeadings
  );

  $effect(() => {
    if (isEditing) {
      editLabel = untrack(() => item.label);
      void tick().then(() => renameInput?.focus());
    }
  });

  function activate() {
    if (isSection) {
      nav.onSelectSection(item.id);
      return;
    }
    if (isUnavailable) return;
    if (pageItem) {
      void openSpacePage(pageItem);
      return;
    }
    if (!resourceItem) return;
    if (isSubSpace) nav.onFocusSpace(resourceItem);
    else nav.onOpen(resourceItem);
  }

  function onRowKeydown(event: KeyboardEvent) {
    if (!nav.isEditMode || !event.altKey) return;
    const moves: Record<string, "up" | "down" | "indent" | "outdent"> = {
      ArrowUp: "up",
      ArrowDown: "down",
      ArrowRight: "indent",
      ArrowLeft: "outdent"
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    nav.onKeyboardMove(item.id, move);
  }

  function saveLabel() {
    if (!isEditing) return;
    const trimmed = editLabel.trim();
    if ((trimmed || isDivider) && trimmed !== item.label)
      nav.onRename(item.id, trimmed);
    else nav.onCancelEdit();
  }

  function onRenameKeyup(event: CustomEvent<{ event: KeyboardEvent }>) {
    if (event.detail.event.key === "Escape") nav.onCancelEdit();
  }

  function handleDragStart(event: DragEvent) {
    if (!nav.isEditMode || isEditing) return;
    event.stopPropagation();
    event.dataTransfer?.setData("text/plain", item.id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    nav.onDragStart(item.id);
  }

  function handleDragEnd(event: DragEvent) {
    event.stopPropagation();
    dropPosition = null;
    nav.onDragEnd();
  }

  function resolveDropPosition(event: DragEvent): SpaceDropPosition {
    const element = event.currentTarget as HTMLElement;
    const { top, height } = element.getBoundingClientRect();
    const offset = event.clientY - top;
    if (!isSection) return offset < height / 2 ? "before" : "after";
    if (offset < height / 4) return "before";
    if (offset > (height * 3) / 4) return "after";
    return "inside";
  }

  function canAcceptDrop() {
    return (
      nav.isEditMode &&
      Boolean(nav.draggedItemId) &&
      nav.draggedItemId !== item.id
    );
  }

  function handleDragOver(event: DragEvent) {
    if (!canAcceptDrop()) return;
    event.preventDefault();
    event.stopPropagation();
    dropPosition = resolveDropPosition(event);
  }

  function handleDragLeave(event: DragEvent) {
    const related = event.relatedTarget as Node | null;
    if (
      !(event.currentTarget instanceof HTMLElement) ||
      !related ||
      !event.currentTarget.contains(related)
    ) {
      dropPosition = null;
    }
  }

  function handleDrop(event: DragEvent) {
    if (!canAcceptDrop()) return;
    event.preventDefault();
    event.stopPropagation();
    const position = dropPosition ?? resolveDropPosition(event);
    dropPosition = null;
    nav.onDrop({ itemId: nav.draggedItemId!, targetId: item.id, position });
  }
  const isGripShown = $derived(nav.isEditMode && !isEditing);
</script>

<li
  class={cn("flex flex-col w-full", isDivider && "pt-4")}
  data-id={item.id}
  data-testid="space-nav-item"
  data-item-type={item.type}
>
  <div
    class={cn(
      "group relative flex items-center gap-1 pr-1 py-1 border-y transition-colors",
      {
        "bg-bgs2 border-brs2 app-framed:bg-bgs3": isActive || isAddTarget,
        "border-transparent hover:bg-bgs2-striped":
          !isActive && !isAddTarget && !isDivider,
        "border-transparent": isDivider,
        "opacity-50": nav.draggedItemId === item.id,
        "border-t-aps1": dropPosition === "before",
        "border-b-aps1": dropPosition === "after",
        "bg-aps3/40": dropPosition === "inside",
        "app-framed:mx-2 app-framed:rounded-[var(--app-control-radius)]": true,
        "app-framed:border-transparent": !dropPosition
      }
    )}
    style:padding-left={`${Math.min(depth * 1, 5) + 0.25}rem`}
    role="presentation"
    use:popover={{
      content: ContextMenu,
      placement: Placement.BottomLeft,
      triggerMethod: [PopoverTriggerMethod.RIGHT_CLICK],
      id: `space-nav-item-menu-${item.id}`,
      groupId: "spaceNavItemContextMenuGroup",
      componentProps: { menuResolver: resolveRowMenu }
    }}
    draggable={nav.isEditMode && !isEditing}
    ondragstart={handleDragStart}
    ondragend={handleDragEnd}
    ondragover={handleDragOver}
    ondragleave={handleDragLeave}
    ondrop={handleDrop}
  >
    {#if isGripShown}
      <span
        class="flex w-4 shrink-0 items-center justify-center cursor-grab"
        aria-hidden="true"
      >
        <Icon icon="rearrange" size={Size.sm} class="stroke-fgs3" />
      </span>
    {/if}
    {#if isExpandable}
      <Button
        icon={isExpanded ? "chevron-down" : "chevron-right"}
        class="-mr-1"
        size={Size.xs}
        style={ButtonStyle.GHOST}
        isSquare={true}
        {parentBgIndex}
        ariaLabel={isExpanded ? `Collapse ${label}` : `Expand ${label}`}
        ariaExpanded={isExpanded}
        onclick={() => nav.onToggle(item.id, isSection)}
      />
    {/if}
    {#if isEditing}
      <div class="flex-1 min-w-0" data-testid="space-nav-rename">
        <TextInput
          bind:this={renameInput}
          bind:value={editLabel}
          fieldSize={Size.sm}
          placeholder={isDivider ? "Divider label (optional)" : "Section name"}
          isShowSaveControl={true}
          isPreventKeyboardToolbar={true}
          onSave={saveLabel}
          onCancel={() => nav.onCancelEdit()}
          onEnter={saveLabel}
          onKeyup={onRenameKeyup}
        />
      </div>
    {:else if isDivider}
      <UnstyledButton
        type="button"
        class="flex flex-1 min-w-0 items-center gap-2 h-6 text-left"
        aria-label={item.label ? `Rename ${item.label}` : "Add a label"}
        data-testid="space-nav-divider"
        onclick={() => nav.onStartEdit(item.id)}
      >
        {#if item.label || nav.isEditMode}
          <span
            class={cn(
              "shrink-0 max-w-[70%] truncate text-b4 font-medium uppercase tracking-wide",
              item.label ? "text-fgs3" : "text-fgs4"
            )}>{item.label || "Add label"}</span
          >
        {/if}
        <span class="flex-1 h-px bg-brs2" aria-hidden="true"></span>
      </UnstyledButton>
    {:else}
      <UnstyledButton
        type="button"
        class={cn(
          "flex flex-1 min-w-0 items-center gap-2 px-1 py-1 rounded-md text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-aps1",
          {
            "cursor-not-allowed": isUnavailable,
            "font-medium": isSection
          }
        )}
        data-role="space-item-main"
        aria-current={isActive ? "true" : undefined}
        aria-disabled={isUnavailable ? "true" : undefined}
        {@attach fromAction(tooltip, () => ({
          text: status?.text,
          disabled: !status,
          isPerPointer: true,
          direction: Placement.Bottom
        }))}
        onclick={activate}
        ondblclick={() => {
          if (isSection) nav.onStartEdit(item.id);
        }}
        onkeydown={onRowKeydown}
      >
        <span
          class={cn("flex w-5 h-5 shrink-0 items-center justify-center", {
            "opacity-50": Boolean(status),
            hidden: isExpandable
          })}
        >
          {#if avatar}
            <AvatarRenderer {avatar} size={Size.sm} />
          {:else}
            <Icon
              icon={isSection
                ? "folder"
                : pageItem
                  ? (pageRoute?.action.icon ?? "link")
                  : resolveResourceIcon(resourceItem!.resourceType)}
              size={Size.sm}
              class="stroke-fgs2"
            />
          {/if}
        </span>
        <span
          class={cn("truncate text-b2", {
            "app-framed:text-aps1": (isActive || isAddTarget) && !status,
            "text-fgs3": Boolean(status),
            "line-through": status?.kind === "trashed"
          })}
        >
          {label}
        </span>
        {#if status}
          <span class="ml-auto shrink-0 text-b4 text-fgs3">{status.text}</span>
        {:else if isSubSpace}
          <Icon
            icon="chevron-right"
            size={Size.xs}
            class="ml-auto shrink-0 stroke-fgs3"
          />
        {:else if isSection && item.children?.length}
          <span class="ml-auto shrink-0 text-b3 text-fgs3">
            {item.children.length}
          </span>
        {/if}
      </UnstyledButton>
    {/if}
    {#if isActive && resourceItem && !isSubSpace && !nav.isEditMode}
      <span
        class="pointer-events-none absolute inset-0 flex items-center justify-end pr-3 rounded-[inherit] bg-bgs3-striped text-b4 text-fgs3 opacity-0 group-hover:opacity-100 transition-opacity [mask-image:linear-gradient(to_left,black_30%,transparent_80%)] [-webkit-mask-image:linear-gradient(to_left,black_30%,transparent_80%)]"
        data-testid="space-item-close-hint"
        aria-hidden="true"
      >
        Click to close
      </span>
    {/if}
    {#if nav.isEditMode && !isEditing}
      <div class="flex shrink-0 items-center">
        {#if isSection}
          <Button
            icon="plus"
            size={Size.sm}
            tooltip="Add section inside"
            ariaLabel={`Add section inside ${label}`}
            onclick={() => nav.onAddSection(item.id)}
          />
          <Button
            icon="edit"
            size={Size.sm}
            tooltip="Rename"
            ariaLabel={`Rename ${label}`}
            onclick={() => nav.onStartEdit(item.id)}
          />
        {/if}
        <Button
          icon="trash"
          size={Size.sm}
          style={ButtonStyle.GHOST}
          tooltip={isSection
            ? "Delete section"
            : isDivider
              ? "Remove divider"
              : "Remove from space"}
          ariaLabel={isSection ? `Delete ${label}` : `Remove ${label}`}
          onclick={() => nav.onDelete(item, label)}
        />
      </div>
    {/if}
  </div>
  {#if isSection && isExpanded && item.children?.length}
    <ul class="flex flex-col">
      {#each item.children as child (child.id)}
        <SpaceNavItem item={child} depth={depth + 1} {nav} />
      {/each}
    </ul>
  {:else if hasHeadings && isExpanded && resourceItem}
    <SpaceHeadingTree
      nodeId={resourceItem.resourceId.toString()}
      depth={depth + 1}
      activeHeadingId={isActive ? nav.activeHeadingId : undefined}
      onSelect={(headingId) => nav.onOpenHeading(resourceItem, headingId)}
    />
  {/if}
</li>
