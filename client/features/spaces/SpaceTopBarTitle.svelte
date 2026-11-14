<script lang="ts">
  import { derived } from "svelte/store";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { popover, tooltip } from "@21n/ui/actions/popover.action";
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import {
    AvatarType,
    type IAvatar
  } from "@21n/ui/elements/avatarPicker/avatar.type";
  import { isValidAvatar } from "@nucleum/features/records/avatar/avatar.utils";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { resolveResourceIcon } from "@nucleum/datafn/resource.utils";
  import AvatarPicker from "@nucleum/features/records/avatar/AvatarPicker.svelte";
  import ContextZoneEditableTitle, {
    type EditableTitleStore
  } from "@nucleum/features/records/ContextZoneEditableTitle.svelte";
  import type { ActiveSpaceStore } from "@nucleum/features/spaces/space.store";

  let {
    store,
    isCompact = false,
    onBack = undefined,
    onSelect = undefined
  }: {
    store: ActiveSpaceStore;
    /** A small read-only name, for the row above an item opened inside. */
    isCompact?: boolean;
    /** With `isCompact`: steps back from the item opened inside the space. */
    onBack?: () => void;
    /** With `isCompact`: shows the space itself, closing the open item. */
    onSelect?: () => void;
  } = $props();

  /** Renames through the space's own title-editing flag and label. */
  const titleStore: EditableTitleStore = {
    id: store.id,
    subscribe: derived(store, (space) => ({
      label: space?.label,
      isInEditMode: Boolean(space?.isTitleEditing)
    })).subscribe,
    modify: ({ label }) => store.updateLabel(label.trim()),
    toggleEditMode: (value) => store.setTitleEditing(value)
  };

  let avatarButton = $state<HTMLButtonElement | undefined>();
  let isPickerOpen = $state(false);
  function closePicker() {
    avatarButton?.dispatchEvent(new CustomEvent("hide"));
  }
  function pickAvatar(value: any) {
    if (!value) return;
    const avatar = {
      ...value,
      type: "color" in value ? AvatarType.ICON : AvatarType.EMOJI
    } as IAvatar;
    closePicker();
    void store.updateAvatar(avatar);
  }
  function clearAvatar() {
    closePicker();
    void store.updateAvatar(undefined);
  }
</script>

{#snippet avatar()}
  <button
    bind:this={avatarButton}
    type="button"
    class={cn(
      "inline-flex shrink-0 items-center justify-center rounded-md text-fgs2 hover:bg-bgs3 aria-expanded:bg-bgs3",
      "w-8 h-8"
    )}
    aria-label="Change the space icon"
    data-testid="space-top-bar-avatar"
    onchange={(event: Event) =>
      (isPickerOpen =
        (event as CustomEvent<{ open: boolean }>).detail?.open ?? false)}
    use:tooltip={{
      text: "Change icon",
      isPlainText: true,
      direction: Placement.Bottom,
      disabled: isPickerOpen
    }}
    use:popover={{
      content: AvatarPicker,
      placement: Placement.BottomLeft,
      isRenderAsModalForCW: true,
      cwModalPosition: Placement.Top,
      id: "space-top-bar-avatar-picker",
      componentProps: {
        avatarClickCallback: pickAvatar,
        deleteCallback: clearAvatar,
        closeCallback: closePicker
      }
    }}
  >
    {#if isValidAvatar($store?.avatar)}
      <AvatarRenderer
        avatar={$store!.avatar!}
        size={Size.sm}
      />
    {:else}
      <Icon icon={resolveResourceIcon(Resource.space)} size={Size.sm} />
    {/if}
  </button>
{/snippet}

{#if isCompact}
  <span class="flex items-center min-w-0" data-testid="space-top-bar-host-title">
    {#if onBack}
      <!-- Hangs in the tab's left padding so both rows keep one left edge. -->
      <button
        type="button"
        class="absolute -left-[18px] top-1/2 -translate-y-1/2 inline-flex items-center justify-center w-4 h-6 rounded text-fgs2 hover:bg-bgs3 hover:text-fgs1"
        aria-label="Back"
        data-testid="space-top-bar-back"
        use:tooltip={{ text: "Back", isPlainText: true, direction: Placement.Bottom }}
        onclick={onBack}
      >
        <Icon icon="chevron-left" size={Size.xs} />
      </button>
    {/if}
    <button
      type="button"
      class="flex items-center gap-2.5 min-w-0 h-4 pl-1 pr-1.5 rounded text-b3 text-fgs2 hover:bg-bgs3 hover:text-fgs1"
      data-testid="space-top-bar-space"
      use:tooltip={{
        text: `Show ${$store?.label || "Untitled space"}`,
        isPlainText: true,
        direction: Placement.Bottom
      }}
      onclick={onSelect}
    >
      <span class="inline-flex shrink-0 items-center justify-center w-4 h-4">
        {#if isValidAvatar($store?.avatar)}
          <AvatarRenderer avatar={$store!.avatar!} size={Size.xs} />
        {:else}
          <Icon icon={resolveResourceIcon(Resource.space)} size={Size.xs} />
        {/if}
      </span>
      <span class="truncate">{$store?.label || "Untitled space"}</span>
    </button>
  </span>
{:else}
  <ContextZoneEditableTitle
    store={titleStore}
    label={$store?.label || "Untitled space"}
    placeholder="Untitled space"
    inputLabel="Space name"
    renameLabel="Rename"
    testId="space-top-bar-title"
    leading={avatar}
    class="max-w-[16rem]"
  />
{/if}
