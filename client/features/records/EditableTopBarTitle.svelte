<script lang="ts">
  import { writable, derived } from "svelte/store";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { popover, tooltip } from "@21n/ui/actions/popover.action";
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import {
    AvatarType,
    type IAvatar
  } from "@21n/ui/elements/avatarPicker/avatar.type";
  import { isValidAvatar } from "@nucleum/features/records/avatar/avatar.utils";
  import AvatarPicker from "@nucleum/features/records/avatar/AvatarPicker.svelte";
  import ContextZoneEditableTitle from "@nucleum/features/records/ContextZoneEditableTitle.svelte";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";

  let {
    id,
    label,
    avatar = undefined,
    fallbackIcon,
    placeholder,
    inputLabel,
    testId,
    onRename,
    onAvatarChange,
    isEditing = undefined,
    onEditingChange = undefined
  }: {
    id: IRecordId;
    label: string | undefined;
    avatar?: IAvatar;
    /** Shown when there is no avatar. */
    fallbackIcon: string;
    placeholder: string;
    inputLabel: string;
    testId: string;
    onRename: (label: string) => Promise<unknown>;
    onAvatarChange: (avatar: IAvatar | undefined) => unknown;
    /**
     * Renaming state kept by the record, such as a space's own flag so its
     * menu can start renaming; kept here when left out.
     */
    isEditing?: boolean;
    onEditingChange?: (isEditing: boolean) => void;
  } = $props();

  const localEditing = writable(false);
  const labelStore = writable<string | undefined>(undefined);
  const editingStore = writable(false);
  $effect(() => labelStore.set(label));
  $effect(() => editingStore.set(isEditing ?? $localEditing));

  const titleStore = {
    get id() {
      return id;
    },
    subscribe: derived([labelStore, editingStore], ([value, editing]) => ({
      label: value,
      isInEditMode: editing
    })).subscribe,
    modify: ({ label: next }: { label: string }) => onRename(next.trim()),
    toggleEditMode: (value: boolean) => {
      if (onEditingChange) onEditingChange(value);
      else localEditing.set(value);
    }
  };

  let avatarButton = $state<HTMLButtonElement | undefined>();
  let isPickerOpen = $state(false);
  function closePicker() {
    avatarButton?.dispatchEvent(new CustomEvent("hide"));
  }
  function pickAvatar(value: any) {
    if (!value) return;
    closePicker();
    onAvatarChange({
      ...value,
      type: "color" in value ? AvatarType.ICON : AvatarType.EMOJI
    } as IAvatar);
  }
  function clearAvatar() {
    closePicker();
    onAvatarChange(undefined);
  }
</script>

{#snippet avatarSlot()}
  <button
    bind:this={avatarButton}
    type="button"
    class="inline-flex shrink-0 items-center justify-center self-stretch min-w-8 px-1 rounded-md text-fgs2 hover:bg-bgs3 aria-expanded:bg-bgs3 app-framed:self-center app-framed:h-10 app-framed:rounded-[var(--app-control-radius)]"
    aria-label="Change the icon"
    data-testid={`${testId}-avatar`}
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
      id: `${testId}-avatar-picker`,
      componentProps: {
        avatarClickCallback: pickAvatar,
        deleteCallback: clearAvatar,
        closeCallback: closePicker
      }
    }}
  >
    {#if isValidAvatar(avatar)}
      <AvatarRenderer avatar={avatar!} size={Size.md} />
    {:else}
      <Icon icon={fallbackIcon} size={Size.md} />
    {/if}
  </button>
{/snippet}

<ContextZoneEditableTitle
  store={titleStore}
  label={label || placeholder}
  {placeholder}
  {inputLabel}
  renameLabel="Rename"
  {testId}
  leading={avatarSlot}
  class="max-w-[16rem]"
/>
