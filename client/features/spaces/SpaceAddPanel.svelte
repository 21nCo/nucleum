<script lang="ts">
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import type { IAvatar } from "@21n/ui/elements/avatarPicker/avatar.type";
  import type { Product } from "@nucleum/client/config/product.type";
  import type { ISpaceNavItem } from "@nucleum/features/spaces/space.type";
  import SpaceItemPicker from "@nucleum/features/spaces/SpaceItemPicker.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import ContextMenu from "@21n/ui/elements/contextMenu/ContextMenu.svelte";
  import { popover } from "@21n/ui/actions/popover.action";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { resolveResourceIcon } from "@nucleum/datafn/resource.utils";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import { resolveSpaceItemResources } from "@nucleum/features/spaces/space.utils";
  import {
    SPACE_CREATABLE_RESOURCES,
    createSpaceItemRecord,
    resolveCreateLabel
  } from "@nucleum/features/spaces/space-item-create";
  import type { Resource } from "@nucleum/datafn/resource.enum";

  let {
    product,
    spaceId,
    focusChain,
    items,
    targetSection = undefined,
    hint,
    class: className = undefined,
    onClearTarget,
    onSelect,
    onAddSection,
    onAddDivider
  }: {
    product: Product;
    spaceId: string;
    /** Spaces open above this one, from the root down. */
    focusChain: string[];
    items: ISpaceNavItem[];
    /** Section that picked records and new sections go into; the root when absent. */
    targetSection?: ISpaceNavItem;
    hint: string;
    class?: string;
    onClearTarget: () => void;
    /** Receives the picked record and the section it was picked for. */
    onSelect: (
      record: { id: string; label: string; avatar?: IAvatar },
      targetId: string | undefined
    ) => void;
    onAddSection: () => void;
    /** Adds a divider line, which can carry a label. */
    onAddDivider: () => void;
  } = $props();

  let newMenuAnchor = $state<HTMLSpanElement | undefined>();
  let isCreating = $state(false);
  /** Types this app can open, offered under New. */
  const creatable = $derived(
    SPACE_CREATABLE_RESOURCES.filter((resource) =>
      resolveSpaceItemResources(product).includes(resource)
    )
  );

  function resolveNewMenu() {
    return [
      {
        group: "new",
        heading: targetSection ? `New in ${targetSection.label}` : "New",
        items: creatable.map((resource) => ({
          label: `New ${resolveCreateLabel(resource)}`,
          value: resource,
          icon: resolveResourceIcon(resource),
          callback: async () => create(resource)
        }))
      }
    ];
  }

  /** Creates an untitled record, adds it here and opens it to name it. */
  async function create(resource: Resource) {
    newMenuAnchor?.dispatchEvent(new CustomEvent("hide"));
    if (isCreating) return;
    const destination = targetSection?.id;
    isCreating = true;
    try {
      const id = await createSpaceItemRecord(resource, "");
      if (!id) throw new Error("Not created");
      onSelect({ id, label: "" }, destination);
    } catch (error) {
      logger.error({ at: "SpaceAddPanel.create", error });
      toasts.error(`Could not create the ${resolveCreateLabel(resource)}`);
    } finally {
      isCreating = false;
    }
  }
</script>

<section class={cn("flex flex-col gap-2", className)} aria-label="Add to space">
  {#if targetSection}
    <div class="flex items-center gap-1 text-b3 text-fgs2">
      <span class="truncate">Adding to {targetSection.label}</span>
      <button
        type="button"
        class="p-0.5 rounded hover:bg-bgs2-striped"
        aria-label="Add to the top level instead"
        onclick={onClearTarget}
      >
        <Icon icon="minus-circle" size={Size.xs} class="stroke-fgs3" />
      </button>
    </div>
  {/if}
  <SpaceItemPicker
    {product}
    currentSpaceId={spaceId}
    {focusChain}
    {items}
    targetLabel={targetSection?.label}
    targetId={targetSection?.id}
    {onSelect}
  />
  <div class="flex flex-wrap items-center gap-1" data-testid="space-add-controls">
    <span
      bind:this={newMenuAnchor}
      class="flex"
      use:popover={{
        content: ContextMenu,
        placement: Placement.TopLeft,
        triggerMethod: [],
        id: `space-new-item-menu-${spaceId}`,
        componentProps: { menuResolver: resolveNewMenu }
      }}
    >
      <Button
        icon="plus"
        label="New"
        size={Size.sm}
        style={ButtonStyle.OUTLINED}
        isLoading={isCreating}
        testId="space-add-new"
        onclick={() => newMenuAnchor?.dispatchEvent(new CustomEvent("show"))}
        tooltip={targetSection ? `Create in ${targetSection.label}` : "Create a new item here"}
      />
    </span>
    <Button
      icon="folder"
      label="Section"
      size={Size.sm}
      style={ButtonStyle.PLAIN}
      testId="space-add-section"
      tooltip={targetSection ? `Add a section in ${targetSection.label}` : "Add a section"}
      onclick={onAddSection}
    />
    <Button
      icon="minus"
      label="Divider"
      size={Size.sm}
      style={ButtonStyle.PLAIN}
      testId="space-add-divider"
      tooltip="Add a divider, with an optional label"
      onclick={onAddDivider}
    />
  </div>
  <p class="text-b4 text-fgs3">{hint}</p>
</section>
