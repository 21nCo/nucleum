<script lang="ts">
  import { writable, derived } from "svelte/store";
  import {
    closePopoverOnEscape,
    listenPopoverOpen
  } from "@nucleum/features/records/popover-anchor";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { popover } from "@21n/ui/actions/popover.action";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import { cn } from "@21n/ui/environment/presentation";
  import { getTitleDensity } from "@nucleum/shell/topNav/contextZone/title-density";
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

  let avatarAnchor = $state<HTMLSpanElement | undefined>();
  /** Set when the title renders in the top bar: full height, or the compact second row. */
  const density = getTitleDensity();
  let isPickerOpen = $state(false);
  function closePicker() {
    avatarAnchor?.dispatchEvent(new CustomEvent("hide"));
  }

  $effect(() => {
    if (!avatarAnchor) return;
    return listenPopoverOpen(avatarAnchor, (open) => (isPickerOpen = open));
  });

  /** Escape closes the open icon picker and returns focus to its button. */
  $effect(() => {
    if (!isPickerOpen) return;
    return closePopoverOnEscape(() => {
      closePicker();
      avatarAnchor
        ?.querySelector<HTMLElement>(`[data-testid="${testId}-avatar"]`)
        ?.focus();
    });
  });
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
  <span
    bind:this={avatarAnchor}
    class={cn(
      "inline-flex shrink-0 items-center",
      density?.() === "bar" && "self-stretch"
    )}
    use:popover={{
      content: AvatarPicker,
      placement: Placement.BottomLeft,
      triggerMethod: [],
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
    <Button
      style={ButtonStyle.GHOST}
      size={density?.() === "compact" ? Size.xs : Size.sm}
      isBoxed={density?.() === "bar"}
      isSquare={true}
      tooltip={isPickerOpen ? undefined : "Change icon"}
      ariaLabel="Change the icon"
      testId={`${testId}-avatar`}
      onclick={() =>
        avatarAnchor?.dispatchEvent(
          new CustomEvent(isPickerOpen ? "hide" : "show")
        )}
    >
      {#if isValidAvatar(avatar)}
        <AvatarRenderer
          avatar={avatar!}
          size={density?.() === "compact" ? Size.sm : Size.md}
        />
      {:else}
        <Icon
          icon={fallbackIcon}
          size={density?.() === "compact" ? Size.sm : Size.md}
        />
      {/if}
    </Button>
  </span>
{/snippet}

<ContextZoneEditableTitle
  store={titleStore}
  label={label || placeholder}
  {placeholder}
  {inputLabel}
  renameLabel="Rename"
  {testId}
  leading={avatarSlot}
  isSaveShown={true}
  class="max-w-[16rem]"
/>
