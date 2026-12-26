<script module lang="ts">
  let activeOperation = $state<"backup" | "restore">();
</script>

<script lang="ts">
  import { fileDrop } from "@21n/ui/actions/fileDrop.action";
  import { fileStore } from "@nucleum/shared-state/files/file.store";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import InlineInfoBanner from "@21n/ui/elements/text/InlineInfoBanner.svelte";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import {
    datafnRuntime,
    refreshNucleumDatafnStatus
  } from "@nucleum/datafn/datafn.store";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import { ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import { InfoTextType } from "@21n/ui/elements/text/info.type";
  import { parseAndFormatDate } from "@21n/shared-utils/datetime/date-formatting";
  import { stringify } from "@21n/shared-utils/json.utils";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import {
    detectLegacyLocalData,
    exportLegacyLocalData
  } from "@nucleum/persistence/legacy-backup/discovery";
  import { resolveLegacyImportableRecordCount } from "@nucleum/persistence/legacy-backup/summary";
  import type { LegacyLocalDataSummary } from "@nucleum/persistence/legacy-backup/types";
  import { onMount } from "svelte";
  import { createBackupBlob, restoreBackup } from "./backup-and-restore";
  import {
    formatFileToastMessage,
    runWithStatusToast,
    showInfoToast
  } from "./data-settings-feedback";

  let legacyLocalDataSummary = $state<LegacyLocalDataSummary | undefined>(
    undefined
  );
  let isLegacyLocalDataDetectionComplete = $state(false);
  let isLegacyLocalBackupInProgress = $state(false);
  const isUnavailable = $derived(
    !$datafnRuntime?.storage || activeOperation !== undefined
  );
  const legacyLocalRecordCount = $derived(
    resolveLegacyImportableRecordCount(legacyLocalDataSummary)
  );
  const hasLegacyLocalData = $derived(legacyLocalRecordCount > 0);

  onMount(() => {
    void refreshLegacyLocalDataSummary();
  });

  async function handleBackup() {
    if (activeOperation) return;
    if (!$datafnRuntime?.storage) {
      showInfoToast("Local backup is not available in cloud direct mode");
      return;
    }
    activeOperation = "backup";
    try {
      const product = $appStore.product;
      const fileName = `${product}-backup-${parseAndFormatDate(new Date())}.json`;
      await runWithStatusToast(
        "datafn-backup",
        {
          progress: "Preparing backup...",
          success: formatFileToastMessage("Backup downloaded as", fileName),
          failure: "Unable to create backup"
        },
        async () => {
          const blob = await createBackupBlob();
          const isDelivered = await fileStore.downloadFromBlob(blob, {
            fileName: fileName,
            fileNameForEmbed: `${product}_backup`,
            contentType: "application/json",
            isHandleEmbedCase: true
          });
          if (!isDelivered) throw new Error("Backup delivery failed");
        },
        (error) => logger.error({ at: "DataSettings.handleBackup", error })
      );
    } finally {
      activeOperation = undefined;
    }
  }
  async function handleDrop(all: File[]) {
    if (activeOperation) return;
    if (!$datafnRuntime?.storage) {
      showInfoToast("Restore is not available in cloud direct mode");
      return;
    }
    const file = all[0];
    if (!file) {
      toasts.error("No backup file was selected");
      return;
    }
    activeOperation = "restore";
    try {
      await runWithStatusToast(
        "datafn-restore",
        {
          progress: formatFileToastMessage(
            "Restoring data from",
            file.name,
            "..."
          ),
          success: "Data restored successfully",
          failure: "Unable to restore data"
        },
        async () => {
          if (!file.size) throw new Error("Backup file is empty");
          if (!$datafnRuntime) throw new Error("DataFn is not ready");
          await restoreBackup(file, {
            triggerCloneUp: () => $datafnRuntime?.mode === "sync"
          });
          await refreshNucleumDatafnStatus();
        },
        (error) => logger.error({ at: "DataSettings.handleDrop", error })
      );
    } finally {
      activeOperation = undefined;
    }
  }

  async function refreshLegacyLocalDataSummary() {
    try {
      legacyLocalDataSummary = await detectLegacyLocalData($appStore.product);
    } catch (error) {
      logger.error({ at: "refreshLegacyLocalDataSummary", error });
      legacyLocalDataSummary = undefined;
    } finally {
      isLegacyLocalDataDetectionComplete = true;
    }
  }

  async function handleLegacyBackup() {
    isLegacyLocalBackupInProgress = true;
    try {
      const data = await exportLegacyLocalData($appStore.product);
      if (!data?.databases.length) {
        showInfoToast("No legacy local data was found on this device");
        await refreshLegacyLocalDataSummary();
        return;
      }
      const product = $appStore.product;
      const fileName = `${product}-legacy-local-backup-${parseAndFormatDate(new Date(), "iso-short")}.json`;
      const blob = new Blob([stringify(data, { isPreventReplacer: true })], {
        type: "application/json"
      });
      const isDelivered = await fileStore.downloadFromBlob(blob, {
        fileName,
        fileNameForEmbed: `${product}_legacy_local_backup`,
        contentType: "application/json",
        isHandleEmbedCase: true
      });
      if (!isDelivered) throw new Error("Legacy backup delivery failed");
      toasts.success("Legacy local backup downloaded successfully");
      await refreshLegacyLocalDataSummary();
    } catch (error) {
      logger.error({ at: "handleLegacyBackup", error });
      toasts.error("Unable to download legacy local backup");
    } finally {
      isLegacyLocalBackupInProgress = false;
    }
  }
</script>

<section class="flex flex-col gap-4">
  <Text content="Backup and restore" style={TextStyle.SECTION_HEADING} />
  <div class="flex items-center gap-4">
    <Button
      label="Backup"
      icon="download"
      type={ButtonVariant.PRIMARY}
      onclick={handleBackup}
      isLoading={activeOperation === "backup"}
      isDisabled={isUnavailable}
    />
    <div
      use:fileDrop={{
        accept: "application/json",
        onDrop: handleDrop,
        disabled: isUnavailable
      }}
    >
      <Button
        label="Restore"
        icon="restore"
        isLoading={activeOperation === "restore"}
        isDisabled={isUnavailable}
      />
    </div>
  </div>
  <InlineInfoBanner
    type={InfoTextType.WARNING}
    size={Size.sm}
    content="Note: At the moment, Restore only works on new accounts. It might fail if old conflicting data is present."
  />
</section>
{#if isLegacyLocalDataDetectionComplete && hasLegacyLocalData}
  <section class="flex flex-col gap-4">
    <Text content="Legacy local data" style={TextStyle.SECTION_HEADING} />
    <InlineInfoBanner
      type={InfoTextType.WARNING}
      size={Size.sm}
      content={`Old local data was found on this device (${legacyLocalRecordCount} records across ${legacyLocalDataSummary?.databases.length ?? 0} databases). Use the startup recovery prompt to import it into DataFn, or download a raw backup before clearing browser data.`}
    />
    <div>
      <Button
        label="Download legacy backup"
        icon="download"
        type={ButtonVariant.SECONDARY}
        onclick={handleLegacyBackup}
        isLoading={isLegacyLocalBackupInProgress}
      />
    </div>
  </section>
{/if}
