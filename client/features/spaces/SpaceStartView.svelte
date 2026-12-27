<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { ButtonVariant } from "@21n/ui/elements/button/button.type";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import { resolveResourceIcon } from "@nucleum/datafn/resource.utils";
  import { resolveTargetLabel } from "@nucleum/features/spaces/space.utils";
  import type {
    ISpaceItemTarget,
    ISpaceResourceNavItem
  } from "@nucleum/features/spaces/space.type";

  let {
    recent,
    starred,
    targets,
    hasItems,
    onOpen,
    onNewPage,
    onEditItems
  }: {
    /** Items opened recently in this space, newest first. */
    recent: ISpaceResourceNavItem[];
    /** Starred items in this space not already in `recent`. */
    starred: ISpaceResourceNavItem[];
    targets: Record<string, ISpaceItemTarget>;
    /** Whether the space holds any items yet. */
    hasItems: boolean;
    onOpen: (item: ISpaceResourceNavItem) => void;
    /**
     * Writes a new page in this space. Left out where the app can't hold pages
     * in a space, and New page isn't offered.
     */
    onNewPage?: () => void;
    /** Starts editing the space's items. */
    onEditItems: () => void;
  } = $props();

  function labelOf(item: ISpaceResourceNavItem) {
    const target = targets[item.resourceId.toString()];
    return (
      (target ? resolveTargetLabel(target) : undefined) ||
      item.label ||
      "Untitled"
    );
  }
</script>

{#snippet group(heading: string, list: ISpaceResourceNavItem[], testId: string)}
  <section class="flex flex-col gap-2" data-testid={testId}>
    <Text content={heading} style={TextStyle.SECTION_HEADING_SMALL} />
    <ul class="flex flex-col">
      {#each list as item (item.id)}
        {@const avatar =
          targets[item.resourceId.toString()]?.avatar ?? item.avatar}
        <li>
          <UnstyledButton
            type="button"
            class="flex items-center gap-2 w-full h-9 px-2 rounded-md text-left text-b2 text-fgs1 hover:bg-bgs2-striped"
            data-testid="space-start-item"
            onclick={() => onOpen(item)}
          >
            <span class="flex w-5 h-5 shrink-0 items-center justify-center">
              {#if avatar}
                <AvatarRenderer {avatar} size={Size.sm} />
              {:else}
                <Icon
                  icon={resolveResourceIcon(item.resourceType)}
                  size={Size.sm}
                  class="stroke-fgs2"
                />
              {/if}
            </span>
            <span class="truncate">{labelOf(item)}</span>
          </UnstyledButton>
        </li>
      {/each}
    </ul>
  </section>
{/snippet}

<div
  class="flex justify-center w-full h-full overflow-auto px-6 py-16"
  data-testid="space-start"
>
  <div class="flex flex-col gap-8 w-full max-w-md">
    {#if recent.length > 0}
      {@render group("Recent", recent, "space-start-recent")}
    {/if}
    {#if starred.length > 0}
      {@render group("Starred", starred, "space-start-starred")}
    {/if}
    {#if recent.length === 0 && starred.length === 0}
      <div class="flex flex-col gap-1">
        <Text
          content={hasItems
            ? "Pick an item from the side nav"
            : "This space is empty"}
          style={TextStyle.SECTION_HEADING}
        />
        <span class="text-b2 text-fgs3">
          {hasItems
            ? "Items you open show up here next time."
            : onNewPage
              ? "Write a page or add existing items to start building it."
              : "Add existing items to start building it."}
        </span>
      </div>
    {/if}
    <div class="flex flex-wrap gap-2">
      {#if onNewPage}
        <Button
          label="New page"
          icon="plus"
          size={Size.sm}
          variant={ButtonVariant.PRIMARY}
          testId="space-start-new-page"
          onclick={onNewPage}
        />
      {/if}
      <Button
        label="Add items"
        icon="edit"
        size={Size.sm}
        variant={onNewPage ? ButtonVariant.SECONDARY : ButtonVariant.PRIMARY}
        testId="space-start-edit"
        onclick={onEditItems}
      />
    </div>
  </div>
</div>
