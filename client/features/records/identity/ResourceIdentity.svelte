<script lang="ts">
  import { toSvelteDataStore } from "@datafn/svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { popover } from "@21n/ui/actions/popover.action";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import { getTitleDensity } from "@nucleum/shell/topNav/contextZone/title-density";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";
  import { resourceInList } from "@nucleum/datafn/resource.utils";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import IdentityAvatar from "@nucleum/features/records/identity/IdentityAvatar.svelte";
  import ResourceIdentityPopover from "@nucleum/features/records/identity/ResourceIdentityPopover.svelte";
  import {
    resolveIdentityLabel,
    resolveIdentityStack,
    type IdentityCollection
  } from "@nucleum/features/records/identity/resource-identity";

  let {
    collectionIds = [],
    typeIcon,
    typeLabel,
    collectionResource,
    onBrowseType,
    onOpenCollection,
    onLink,
    onUnlink,
    onCreateCollection,
    isReadOnly = false,
    size = undefined
  }: {
    /** Collections the open resource belongs to. */
    collectionIds?: IRecordId[];
    typeIcon: string;
    /** The resource type, such as "Web page" or "Objective". */
    typeLabel: string;
    /** The kind of collection this resource can join, such as objective. */
    collectionResource: Resource;
    /** Opens Library filtered to this resource type. */
    onBrowseType: () => void;
    onOpenCollection: (event: MouseEvent, id: IRecordId) => void;
    onLink: (id: IRecordId) => Promise<unknown>;
    onUnlink: (id: IRecordId) => Promise<unknown>;
    /**
     * Creates a collection of `collectionResource` named `label`, for the
     * popover's Add; the collections feature supplies it.
     */
    onCreateCollection: (
      label: string,
      resource: Resource
    ) => Promise<{ id: IRecordId }>;
    isReadOnly?: boolean;
    /** "lg": larger tiles, for the slot above a body title. */
    size?: "lg";
  } = $props();

  /** Set when the slot renders in the top bar: full height, or the compact second row. */
  const density = getTitleDensity();
  const isLarge = $derived(size === "lg");
  const isBar = $derived(!isLarge && density?.() === "bar");
  const isCompact = $derived(!isLarge && density?.() === "compact");
  const tile = $derived(isLarge ? 34 : isBar ? 26 : isCompact ? 20 : 22);
  const ring = $derived(isLarge ? "ring-bgs1" : "ring-bgs2");

  const ids = $derived(
    Array.from(new Set(collectionIds.map((id) => id.toString())))
  );
  const recordsStore = $derived.by(() =>
    toSvelteDataStore(
      datafn.recordsByIdsSignal({
        ids,
        selectByResource: {
          [Resource.collection]: ["id", "label", "avatar"]
        }
      }),
      { initialData: {} }
    )
  );
  const collections = $derived<IdentityCollection[]>(
    ids
      .map((id) => ($recordsStore as Record<string, any>)?.[id])
      .filter(Boolean)
      .map((record) => ({
        id: record.id,
        label: record.label ?? "",
        avatar: record.avatar
      }))
  );
  const stack = $derived(resolveIdentityStack(collections));
  const label = $derived(resolveIdentityLabel(collections, typeLabel));

  let ref = $state<HTMLSpanElement | undefined>();
  let isOpen = $state(false);
  function close() {
    ref?.dispatchEvent(new CustomEvent("hide"));
  }

  /**
   * The popover reports opening and closing with a "change" event on its
   * anchor that does not bubble, so it is listened to on the anchor itself.
   */
  $effect(() => {
    const anchor = ref;
    if (!anchor) return;
    const onChange = (event: Event) => {
      isOpen =
        (event as CustomEvent<{ open?: boolean }>).detail?.open ?? false;
    };
    anchor.addEventListener("change", onChange);
    return () => anchor.removeEventListener("change", onChange);
  });

  /** Escape closes the open popover and returns focus to its button. */
  $effect(() => {
    if (!isOpen) return;
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      close();
      ref?.querySelector<HTMLElement>('[data-testid="resource-identity"]')?.focus();
    };
    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  });

  async function link(id: IRecordId) {
    if (collections.some((collection) => resourceInList(id)(collection.id))) {
      toasts.error("Already in this collection.");
      return;
    }
    await onLink(id);
  }
</script>

<span
  bind:this={ref}
  class={cn("inline-flex shrink-0 items-center", isBar && "self-stretch")}
  data-testid="resource-identity-anchor"
  use:popover={{
    content: ResourceIdentityPopover,
    placement: Placement.BottomLeft,
    triggerMethod: [],
    id: "resource-identity-popover",
    isRenderAsModalForCW: true,
    cwModalPosition: Placement.Top,
    componentProps: {
      getCollections: () => collections,
      typeIcon,
      typeLabel,
      collectionResource,
      onBrowseType,
      onOpenCollection,
      onLink: link,
      onUnlink,
      onCreateCollection,
      isReadOnly,
      closeCallback: close
    }
  }}
>
  <Button
    style={ButtonStyle.GHOST}
    size={isLarge ? Size.md : isCompact ? Size.xs : Size.sm}
    isBoxed={isBar}
    isSquare={stack.shown.length <= 1}
    tooltip={isOpen ? undefined : label}
    ariaLabel={label}
    testId="resource-identity"
    onclick={() =>
      ref?.dispatchEvent(new CustomEvent(isOpen ? "hide" : "show"))}
  >
    {#if collections.length === 0}
      <Icon
        icon={typeIcon}
        size={isLarge ? Size.lg : isBar ? Size.md : Size.sm}
        class="shrink-0"
      />
    {:else}
      <span
        class="inline-flex items-center"
        data-testid="resource-identity-stack"
      >
        {#each stack.shown as collection, index (collection.id.toString())}
          <IdentityAvatar
            {collection}
            size={tile}
            class={cn("ring-2", ring, { "-ml-1.5": index > 0 })}
          />
        {/each}
        {#if stack.overflow > 0}
          <span
            class={cn(
              "-ml-1.5 inline-flex items-center justify-center rounded-md bg-bgs4 px-1 text-[11px] font-bold text-fgs1 ring-2",
              ring
            )}
            style:height={`${tile}px`}
            style:min-width={`${tile}px`}
            aria-hidden="true">+{stack.overflow}</span
          >
        {/if}
      </span>
    {/if}
  </Button>
</span>
