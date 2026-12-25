<script lang="ts">
  import { onMount } from "svelte";
  import { syncStore } from "@nucleum/extensions/clipper/contentScripts/sync.store";
  import FeedbackPaneBase from "@nucleum/extensions/clipper/feedbackPane/FeedbackPaneBase.svelte";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { SyncStatus } from "@nucleum/extensions/clipper/contentScripts/types";
  import { ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { appEvents } from "@nucleum/shared-state/events/app-events.store";
  import { ClipperExtensionEvent } from "@nucleum/client/runtime/extensions/clipper-event.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
  import { formatDatetime } from "@21n/shared-utils/datetime/date-formatting";
  import Icon from "@21n/ui/elements/Icon.svelte";

  let pane: FeedbackPaneBase;
  const isSyncing = $derived($syncStore.status === SyncStatus.SYNCING);

  /**
   * The only button is disabled during a sync, so the pane takes over its focus.
   */
  $effect.pre(() => {
    if (isSyncing) pane?.takeFocusFromContent();
  });

  onMount(() => {
    logger.log({ at: "SyncPane onMount", syncStore: $syncStore });
  });
  function resolveLabel() {
    if ($syncStore.id === NodeType.KINDLE_BOOK) return "Kindle highlights sync";
  }
  function resolveButtonLabel(status: SyncStatus) {
    switch (status) {
      case SyncStatus.SYNCED:
        return "Resync";
      case SyncStatus.SYNCING:
        return "Syncing...";
      case SyncStatus.NOT_SYNCED:
        return "Start sync";
      default:
        return "Start sync";
    }
  }
</script>

<FeedbackPaneBase bind:this={pane} isTabStop={isSyncing}>
  <div class="flex flex-col gap-3 h-40 justify-between">
    <div class="flex w-full justify-center items-center">{resolveLabel()}</div>
    {#if isSyncing}
      <div class="w-full flex justify-center text-fgs2 text-b3">
        {#if $syncStore.progress}
          {Math.floor($syncStore.progress)}%
        {:else}
          {$syncStore.message}
        {/if}
      </div>
    {/if}
    {#if $syncStore.status === SyncStatus.SYNCED}
      <div class="flex gap-2 items-center w-full justify-center">
        <Icon icon="check-circle" />
        <span>{$syncStore.message ?? "Sync completed."}</span>
      </div>
    {/if}
    {#if $syncStore.status === SyncStatus.ERRORED}
      <div class="flex gap-2 items-center w-full justify-center text-ars1">
        <Icon icon="x-circle" />
        <span>{$syncStore.message ?? "Sync failed."}</span>
      </div>
    {/if}
    <div class="flex w-full justify-center items-center">
      <Button
        icon="sync"
        size={Size.sm}
        type={ButtonVariant.PRIMARY}
        label={resolveButtonLabel($syncStore.status)}
        isDisabled={isSyncing}
        onclick={() => {
          if (isSyncing) return;
          appEvents.publish(ClipperExtensionEvent.START_SYNC);
        }}
      />
    </div>
    {#if $syncStore.lastSyncedAt}
      <span class="text-b3 text-fgs3 w-full flex justify-center">
        <span>
          Last synced: {formatDatetime(
            $userPreferences,
            $syncStore.lastSyncedAt
          )}
        </span>
      </span>
    {/if}
  </div>
</FeedbackPaneBase>
