<script lang="ts">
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
  import { Resource } from "@nucleum/datafn/resource.enum";

  let {
    product,
    spaceId,
    focusChain,
    items,
    targetSection = undefined,
    hint,
    parentBgIndex = 1,
    class: className = undefined,
    onClearTarget,
    onSelect,
    onAddSection,
    onAddDivider = undefined,
    onCreateNode = undefined
  }: {
    product: Product;
    spaceId: string;
    /** Spaces open above this one, from the root down. */
    focusChain: string[];
    items: ISpaceNavItem[];
    /** Section that picked records and new sections go into; the root when absent. */
    targetSection?: ISpaceNavItem;
    hint: string;
    /** Shade of the surface the panel sits on. */
    parentBgIndex?: number;
    class?: string;
    onClearTarget: () => void;
    /** Receives the picked record and the section it was picked for. */
    onSelect: (
      record: { id: string; label: string; avatar?: IAvatar },
      targetId: string | undefined
    ) => void;
    onAddSection: () => void;
    /**
     * Adds a divider line, which can carry a label. Left out where dividers
     * do not show, such as on the wall, which then offers no Divider.
     */
    onAddDivider?: () => void;
    /**
     * Opens Capture in the space to write a new node, added here on save.
     * Left out, a new node is created untitled like other records.
     */
    onCreateNode?: () => void;
  } = $props();

  let newMenuAnchor = $state<HTMLSpanElement | undefined>();
  let isCreating = $state(false);
  /** Types this app can open, offered under New. */
  const creatable = $derived(
    SPACE_CREATABLE_RESOURCES.filter((resource) =>
      resolveSpaceItemResources(product).includes(resource)
    )
  );

  /** The + menu: new records to add here, and sections or dividers to organize them. */
  function resolveNewMenu() {
    const where = targetSection ? ` in ${targetSection.label}` : "";
    return [
      {
        group: "create",
        heading: `Create${where}`,
        items: creatable.map((resource) => ({
          label: `New ${resolveCreateLabel(resource)}`,
          value: resource,
          icon: resolveResourceIcon(resource),
          callback: async () => {
            newMenuAnchor?.dispatchEvent(new CustomEvent("hide"));
            if (resource === Resource.node && onCreateNode) onCreateNode();
            else await create(resource);
          }
        }))
      },
      {
        group: "organize",
        heading: `Organize${where}`,
        items: [
          {
            label: "Section",
            value: "section",
            icon: "folder",
            callback: async () => {
              newMenuAnchor?.dispatchEvent(new CustomEvent("hide"));
              onAddSection();
            }
          },
          ...(onAddDivider
            ? [
                {
                  label: "Divider",
                  value: "divider",
                  icon: "minus",
                  callback: async () => {
                    newMenuAnchor?.dispatchEvent(new CustomEvent("hide"));
                    onAddDivider();
                  }
                }
              ]
            : [])
        ]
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
      <Button
        icon="minus-circle"
        size={Size.xs}
        style={ButtonStyle.GHOST}
        isSquare={true}
        {parentBgIndex}
        ariaLabel="Add to the top level instead"
        onclick={onClearTarget}
      />
    </div>
  {/if}
  <div class="flex items-start gap-1" data-testid="space-add-controls">
    <div class="flex-1 min-w-0">
      <SpaceItemPicker
        {product}
        currentSpaceId={spaceId}
        {focusChain}
        {items}
        targetLabel={targetSection?.label}
        targetId={targetSection?.id}
        {onSelect}
      />
    </div>
    <span
      bind:this={newMenuAnchor}
      class="flex shrink-0"
      use:popover={{
        content: ContextMenu,
        placement: Placement.TopRight,
        triggerMethod: [],
        id: `space-new-item-menu-${spaceId}`,
        componentProps: { menuResolver: resolveNewMenu }
      }}
    >
      <Button
        icon="plus"
        size={Size.md}
        style={ButtonStyle.OUTLINED}
        isSquare={true}
        isLoading={isCreating}
        testId="space-add-new"
        ariaLabel="Create or organize"
        tooltip={targetSection
          ? `Create or organize in ${targetSection.label}`
          : "Create or organize"}
        onclick={() => newMenuAnchor?.dispatchEvent(new CustomEvent("show"))}
      />
    </span>
  </div>
  <p class="text-b4 text-fgs3">{hint}</p>
</section>
