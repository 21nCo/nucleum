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
    isCompact = false
  }: {
    store: ActiveSpaceStore;
    /** Smaller avatar and text, for the row above an item opened inside. */
    isCompact?: boolean;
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
      isCompact ? "w-5 h-5" : "w-8 h-8"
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
        size={isCompact ? Size.xs : Size.sm}
      />
    {:else}
      <Icon icon={resolveResourceIcon(Resource.space)} size={isCompact ? Size.xs : Size.sm} />
    {/if}
  </button>
{/snippet}

<ContextZoneEditableTitle
  store={titleStore}
  label={$store?.label || "Untitled space"}
  placeholder="Untitled space"
  inputLabel="Space name"
  renameLabel="Rename"
  testId="space-top-bar-title"
  leading={avatar}
  class={cn("max-w-[16rem]", isCompact && "text-b3 text-fgs2 py-0 h-5")}
  inputClass={isCompact ? "h-5 w-56 min-w-0 px-1.5 text-b3" : undefined}
/>
