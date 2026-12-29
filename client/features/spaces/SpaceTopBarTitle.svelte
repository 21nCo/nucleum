<script lang="ts">
  import { fromAction } from "svelte/attachments";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { tooltip } from "@21n/ui/actions/popover.action";
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import { isValidAvatar } from "@nucleum/features/records/avatar/avatar.utils";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { resolveResourceIcon } from "@nucleum/datafn/resource.utils";
  import EditableTopBarTitle from "@nucleum/features/records/EditableTopBarTitle.svelte";
  import { ReportedSaveError } from "@nucleum/features/records/reported-save-error";
  import type { ActiveSpaceStore } from "@nucleum/features/spaces/space.store";

  let {
    store,
    isCompact = false,
    onSelect = undefined
  }: {
    store: ActiveSpaceStore;
    /** A small read-only name, for the row above an item opened inside. */
    isCompact?: boolean;
    /** With `isCompact`: shows the space itself, closing the open item. */
    onSelect?: () => void;
  } = $props();

  /**
   * Saves a new space name. The store shows its own error and reports a failed
   * save as false, which is turned into a rejection so the title field keeps
   * the typed name without a second notice.
   */
  async function renameSpace(label: string) {
    if (!(await store.updateLabel(label))) {
      throw new ReportedSaveError("Could not save the space name");
    }
  }
</script>

{#if isCompact}
  <span class="flex items-center min-w-0" data-testid="space-top-bar-host-title">
    <UnstyledButton
      type="button"
      class="flex items-center gap-2.5 min-w-0 h-4 pl-1 pr-1.5 rounded-sm text-b3 text-fgs2 hover:bg-bgs3 hover:text-fgs1"
      data-testid="space-top-bar-space"
      {@attach fromAction(tooltip, () => ({
        text: `Show ${$store?.label || "Untitled space"}`,
        isPlainText: true,
        direction: Placement.Bottom
      }))}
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
    </UnstyledButton>
  </span>
{:else}
  <EditableTopBarTitle
    id={store.id}
    label={$store?.label}
    avatar={$store?.avatar}
    fallbackIcon={resolveResourceIcon(Resource.space)}
    placeholder="Untitled space"
    inputLabel="Space name"
    testId="space-top-bar-title"
    isEditing={Boolean($store?.isTitleEditing)}
    onEditingChange={(value) => store.setTitleEditing(value)}
    onRename={renameSpace}
    onAvatarChange={(avatar) => store.updateAvatar(avatar)}
  />
{/if}
