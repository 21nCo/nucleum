<script lang="ts">
  import { resolveCaptureSourceReader } from "@nucleum/features/memory/capture/capture-instances";
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import { fileDrop } from "@21n/ui/actions/fileDrop.action";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import Divider from "@21n/ui/elements/Divider.svelte";
  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import InlineErrorMessage from "@21n/ui/elements/text/InlineErrorMessage.svelte";

  import context from "@nucleum/client/runtime/context.store";
  import view from "@21n/ui/environment/view.store";
  import { ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Embed } from "@nucleum/client/runtime/context.type";
  import { wait } from "@21n/shared-utils/wait";
  import { MAX_FILE_SIZE_MB } from "@nucleum/shared-state/files/file.constants";
  import { resolveFileUploadErrorMessage } from "@nucleum/features/memory/capture/upload-error.utils";
  import { MemotronAction } from "@nucleum/features/memory/memory-action.enum";

  import type { IMultiFileCaptureData } from "@nucleum/features/memory/capture/capture.type";
  import { resolveMultipleFilesData } from "@nucleum/features/memory/capture/capture.utils";
  import {
    clipboard,
    type IActiveCaptureStore
  } from "@nucleum/features/memory/capture/capture.store";
  import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
  import { fly } from "svelte/transition";

  let {
    captureStore,
    onClear = undefined,
    saveUploadDetails = false,
    onFilesSaved = undefined
  }: {
    captureStore: IActiveCaptureStore;
    onClear?: (() => void) | undefined;
    saveUploadDetails?: boolean;
    /**
     * Runs with the store the files were saved from, once every file is saved.
     * Read it before a save starts: a host may remove this view while saving.
     */
    onFilesSaved?: ((store: IActiveCaptureStore) => void) | undefined;
  } = $props();
  const captureSource = resolveCaptureSourceReader();

  const imageFileTypes = [
    ".jpg",
    ".png",
    ".jpeg",
    ".webp",
    ".gif",
    ".svg",
    ".heic"
  ];
  const videoFileTypes = [".mp4", ".mov"];
  const audioFileTypes = [".wav", ".mp3"];
  const pdfFileTypes = [".pdf"];

  const supportedFileTypes = [
    ...imageFileTypes,
    ...videoFileTypes,
    ...audioFileTypes,
    ...pdfFileTypes,
    ".md"
  ].join(",");

  let error = $state<string | undefined>(undefined);

  const selectedFiles = $derived($captureStore.selectedFiles);
  const hasMultipleFiles = $derived((selectedFiles?.totalCount ?? 0) > 1);
  const uploadProgressElementId = "node-embed-upload-progress";

  /** Keeps the files in the store, since a host may remove this view while saving. */
  function selectFiles(
    store: IActiveCaptureStore,
    files: IMultiFileCaptureData | undefined
  ) {
    store.update((prev) => ({ ...prev, selectedFiles: files }));
  }

  /** Clears the files that were saved, unless others were chosen meanwhile. */
  function clearSaved(
    store: IActiveCaptureStore,
    saved: IMultiFileCaptureData | undefined
  ) {
    if (store.get().selectedFiles === saved) selectFiles(store, undefined);
  }

  async function handleDrop(
    all: File[],
    valid: File[],
    errors: { file: File; type: string }[]
  ) {
    if (captureStore.get().isSaving) {
      error = "Something went wrong";
      return;
    }
    error = undefined;
    if (errors && errors.length > 0) {
      error = resolveFileUploadErrorMessage(errors, {
        maxFileSizeMB: MAX_FILE_SIZE_MB
      });
      return;
    }
    if (all.length === 1) {
      selectFiles(captureStore, undefined);
      await saveSingleFile(all[0]);
    } else if (all.length > 1) {
      const files = resolveMultipleFilesData(all, MAX_FILE_SIZE_MB);
      if (files.sizeExceededCount > 0) {
        error = `${files.sizeExceededCount} files exceed the maximum size of ${MAX_FILE_SIZE_MB} MB.`;
      } else {
        selectFiles(captureStore, files);
      }
    }
  }

  async function saveSingleFile(file: File) {
    const store = captureStore;
    const retried = selectedFiles;
    const onSaved = onFilesSaved;
    const selection = retried ?? resolveMultipleFilesData([file], MAX_FILE_SIZE_MB);
    const uploadDetails = saveUploadDetails ? selection.files[0] : undefined;
    error = undefined;
    try {
      const saved = await store.saveFile(file, undefined, {
        source: captureSource(),
        uploadDetails,
        isErrorToastSuppressed: true
      });
      const isSaved = !!saved && "id" in saved;
      if (!isSaved && uploadDetails?.savedNode) {
        selectFiles(store, selection);
        return;
      }
      if (retried && !isSaved) {
        throw new Error("The selected file was not saved");
      }
      clearSaved(store, retried);
      if (isSaved) onSaved?.(store);
    } catch (e: any) {
      if (store.reportNoteNotStored(e)) {
        selectFiles(store, selection);
        return;
      }
      logger.error({ at: "FileUploader.saveSingleFile", error: e });
      error = "Something went wrong";
    } finally {
      store.update((prev) => ({ ...prev, isSaving: false }));
    }
  }

  function saveSelectedFile(e: MouseEvent) {
    e?.stopPropagation();
    if (selectedFiles) void saveSingleFile(selectedFiles.files[0].file);
  }

  async function saveAll(e: MouseEvent) {
    if (e) e.stopPropagation();
    if (!selectedFiles) return;
    const store = captureStore;
    const saved = selectedFiles;
    const onSaved = onFilesSaved;
    const saveDetails = saveUploadDetails;
    error = undefined;
    store.update((prev) => ({ ...prev, isSaving: true }));
    await wait(10);
    try {
      const result = await store.saveMultipleFiles(saved.files, {
        uploadProgressId: uploadProgressElementId,
        source: captureSource(),
        saveUploadDetails: saveDetails
      });
      if (result) clearSaved(store, saved);
      if (result?.length) onSaved?.(store);
    } catch (error) {
      if (!store.reportNoteNotStored(error)) throw error;
    }
  }
  async function handleInsertIntoMd(e: MouseEvent) {
    if (e) e.stopPropagation();
    if (!selectedFiles) return;
    clipboard.set({
      multipleFiles: selectedFiles
    });
    requireCommandHost().runAction(MemotronAction.CAPTURE_SECONDARY, {
      searchParams: {
        [AppSearchParam.CLIPBOARD]: true
      },
      componentParams: {
        captureId: $captureStore.id
      }
    });
  }
</script>

<div
  class="w-full h-full flex flex-col items-center justify-center"
  in:fly={{ duration: 300, y: 100 }}
>
  {#if $captureStore.isSaving && !hasMultipleFiles}
    <EmptyStatusView
      isLoadingState={true}
      loadingText="Processing and uploading..."
    />
  {:else}
    <div
      class="flex flex-col gap-6 w-full mo:h-9/10 h-full justify-between items-center border border-dashed border-brs3 bg-bgs2/50 rounded-md"
      use:fileDrop={{
        accept: supportedFileTypes,
        multiple: true,
        maxSize: MAX_FILE_SIZE_MB * 1024 * 1024,
        onDrop: handleDrop,
        dragOverClass: ["bg-bgs2/100", "border-fgs3"]
      }}
    >
      <div class="flex w-full justify-end p-3">
        <div>
          <Button
            icon="back"
            tooltip="Go back"
            parentBgIndex={2}
            onclick={() => onClear?.()}
          />
        </div>
      </div>
      <div class="flex flex-col items-center gap-6 w-full">
        <div class="flex flex-col items-center gap-2">
          {#if $captureStore.isSaving}
            <div class="flex items-center gap-1">
              <span class="text-fgs3 text-b3">Processing and uploading...</span>
              <span id={uploadProgressElementId} class="text-fgs3 text-b3"
              ></span>
            </div>
          {:else if hasMultipleFiles}
            <div>
              {selectedFiles?.files.length} files selected
            </div>
          {:else if selectedFiles}
            <div>1 file selected</div>
          {:else}
            <div class="text-fgs1">
              {#if $context.embed === Embed.HANDSET}
                Browse files
              {:else}
                Drag and drop your files here
              {/if}
            </div>
            <div class="flex gap-3 items-center">
              <Icon icon="ph:image" class="stroke-fgs3" />
              <Icon icon="ph:music-note" class="stroke-fgs3" />
              <Icon icon="ph:file-pdf" class="stroke-fgs3" />
            </div>
          {/if}
        </div>
        <div class="w-1/2">
          <Divider />
        </div>
        <div class="flex mo:flex-col gap-3">
          {#if hasMultipleFiles}
            <Button
              label="Save all"
              isLoading={$captureStore.isSaving}
              type={ButtonVariant.PRIMARY}
              icon="proceed"
              parentBgIndex={2}
              onclick={saveAll}
            />
            <Button
              label="Insert into markdown"
              icon="markdown"
              parentBgIndex={2}
              onclick={handleInsertIntoMd}
            />
          {:else if selectedFiles}
            <Button
              label="Save"
              type={ButtonVariant.PRIMARY}
              icon="proceed"
              parentBgIndex={2}
              onclick={saveSelectedFile}
            />
          {:else}
            <Button label="Select file" icon="upload" parentBgIndex={2} />
          {/if}
        </div>
        {#if error}
          <InlineErrorMessage {error} isDissappear={false} />
        {/if}
      </div>
      <div class="flex mo:flex-col text-fgs3 text-b3 gap-3 p-3">
        <span
          >Currently accepted file types: <b> image, audio, pdf, md </b>
        </span>
        {#if !$view.isConstrainedWidth}
          |
        {/if}
        <span>Max size per file: {MAX_FILE_SIZE_MB}MB</span>
      </div>
    </div>
  {/if}
</div>
