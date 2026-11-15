<svelte:options runes={true} />

<script lang="ts">
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";
  import Badge from "@21n/ui/elements/text/Badge.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { resourceAction } from "@nucleum/datafn/resource.utils";
  import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
  import InfoCard from "@nucleum/features/memory/node/metadata/InfoCard.svelte";
  import OverviewSection from "@nucleum/features/records/overview/OverviewSection.svelte";
  import {
    CollectionType,
    type IActiveCollection
  } from "@nucleum/features/collections/collection.type";
  import type { IProperty } from "@nucleum/features/collections/properties/property.type";

  let {
    collection,
    itemCount,
    isReadOnly = false
  }: {
    collection: IActiveCollection;
    /** Items currently in the collection. */
    itemCount: number;
    isReadOnly?: boolean;
  } = $props();

  const properties = $derived(
    (collection.properties ?? []).filter((property): property is IProperty =>
      Boolean(property)
    )
  );
  const isTyped = $derived(collection.type === CollectionType.TYPED);

  /** Opens the collection's property editor, where "Always show" is set. */
  function editProperties() {
    requireCommandHost().runAction(
      resourceAction(Resource.property, ResourceActionType.EDIT),
      { componentParams: { id: collection.id } }
    );
  }
</script>

<div
  class="flex flex-col gap-6 w-full px-3 pt-4 pb-6"
  data-testid="collection-overview-panel"
>
  {#if collection.description}
    <OverviewSection title="About" testId="collection-overview-about">
      <p class="text-b2 text-fgs2 whitespace-pre-line userdata">
        {collection.description}
      </p>
    </OverviewSection>
  {/if}
  {#if isTyped}
    <OverviewSection
      title="Properties"
      actionLabel={isReadOnly ? undefined : "Edit"}
      actionTestId="collection-overview-edit-properties"
      onAction={editProperties}
      testId="collection-overview-properties"
    >
      {#if properties.length > 0}
        <ul class="flex flex-col gap-1">
          {#each properties as property (property.id)}
            <li class="flex items-center justify-between gap-2 min-h-7">
              <span class="truncate text-b2 text-fgs1 userdata">
                {property.label || "Untitled"}
              </span>
              {#if property.isShowOnNodePage}
                <Badge text="Always show" size={Size.sm} parentBgIndex={2} />
              {/if}
            </li>
          {/each}
        </ul>
        <span class="text-b3 text-fgs3">
          Properties set to always show appear in each item's side panel.
        </span>
      {:else}
        <span class="text-b3 text-fgs3">No properties yet.</span>
      {/if}
    </OverviewSection>
  {/if}
  <OverviewSection title="Details" testId="collection-overview-details">
    <div class="w-full grid grid-cols-2 gap-2">
      <InfoCard
        label="Items"
        value={itemCount}
        parentBgIndex={2}
      />
      <InfoCard
        label="Views"
        value={collection.views?.length ?? 0}
        parentBgIndex={2}
      />
      {#if collection.createdAt}
        <InfoCard
          label="Created"
          value={new Date(collection.createdAt).toISOString()}
          parentBgIndex={2}
        />
      {/if}
      {#if collection.updatedAt}
        <InfoCard
          label="Updated"
          value={new Date(collection.updatedAt).toISOString()}
          parentBgIndex={2}
        />
      {/if}
    </div>
  </OverviewSection>
</div>
