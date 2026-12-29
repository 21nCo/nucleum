<script lang="ts">
  import { resolveCaptureSourceReader } from "@nucleum/features/memory/capture/capture-instances";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { PlayActionState } from "@nucleum/shared-state/events/event.enum";
  import { TimeFormat } from "@21n/shared-utils/datetime/duration.type";
  import { formatSeconds } from "@21n/ui/elements/time/duration-format";
  import WaveSurfer from "wavesurfer.js";
  import RecordPlugin from "wavesurfer.js/dist/plugins/record";
  import { retrieveCurrentColors } from "@21n/theme/color-presentation";
  import appearance from "@nucleum/shared-state/appearance/appearance.store";
  import view from "@21n/ui/environment/view.store";
  import PlayerControl from "@21n/ui/elements/player/controls/PlayerControl.svelte";
  import { onDestroy } from "svelte";
  import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";
  import type {
    FillEmbed,
    IActiveCaptureStore
  } from "@nucleum/features/memory/capture/capture.store";
  import type { IUnsavedRecording } from "@nucleum/features/memory/capture/capture.type";
  import InlineErrorMessage from "@21n/ui/elements/text/InlineErrorMessage.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import {
    confirmationNotification,
    toasts
  } from "@nucleum/shared-state/notifications/notification.store";
  import { isUploadFailureShown } from "@nucleum/shared-state/files/file-upload";
  import { cn } from "@21n/ui/environment/presentation";
  import { logger } from "@nucleum/client/runtime/logging/logger";

  let {
    captureStore,
    accessPoint = ResourceAccessPoint.CAPTURE,
    creationContext = undefined,
    embedBlockId = undefined,
    embeddedId = undefined,
    fillEmbed = undefined,
    onSaved = undefined,
    onClear = undefined
  }: {
    captureStore: IActiveCaptureStore;
    accessPoint?: ResourceAccessPoint;
    creationContext?: IRecordId | undefined;
    /** Embed block the recording is made in; the capture store keeps a recording it could not save under it. */
    embedBlockId?: IRecordId | undefined;
    /** What that block refers to in this view. */
    embeddedId?: IRecordId | undefined;
    /** Puts a stored recording into that block of this view. */
    fillEmbed?: FillEmbed | undefined;
    onSaved?: ((result: any) => void) | undefined;
    onClear?: (() => void) | undefined;
  } = $props();
  const captureSource = resolveCaptureSourceReader();

  let recordingState = $state(PlayActionState.NOT_STARTED);
  let url: string;
  let recordingDuration = $state(0);
  let blobRefernce: any = undefined;
  let wavesurfer: WaveSurfer;
  let record: RecordPlugin;
  let isShowPreview = $state(false);
  let error = $state<string | undefined>(undefined);
  let isSavingRecording = false;
  /** What the embed block referred to when the recording started. */
  let recordedReference: IRecordId | undefined;
  /** The recording finished in this view, until it is stored or kept. */
  let finishedData: Blob | undefined;
  let isRecordingUnsaved = $state(false);
  let isRecordingFinished = $state(false);
  const unsavedRecording = $derived.by(() => {
    if (accessPoint !== ResourceAccessPoint.MARKDOWN_EMBED) {
      return $captureStore.unsavedRecording;
    }
    return embedBlockId
      ? $captureStore.unsavedEmbedRecordings?.[embedBlockId]
      : undefined;
  });
  /** A recording whose save started in an earlier view of this embed. */
  const savingRecording = $derived(
    embedBlockId && !isShowPreview && !unsavedRecording
      ? captureStore.resolveSavingEmbedRecording(embedBlockId)
      : undefined
  );
  const shownRecording = $derived(unsavedRecording ?? savingRecording);
  const currentColors: any = retrieveCurrentColors($appearance);

  $effect(() => {
    if (
      isRecordingUnsaved &&
      accessPoint === ResourceAccessPoint.MARKDOWN_EMBED
    ) {
      return captureStore.holdForEmbedRecorder(
        isRecordingFinished ? PlayActionState.STOPPED : recordingState
      );
    }
  });

  onDestroy(() => {
    cleanup();
  });

  function startRecording() {
    isShowPreview = true;
    recordedReference = embeddedId || undefined;
    finishedData = undefined;
    if (record?.isRecording()) {
      record.unAll();
      record.destroy();
      url = "";
      blobRefernce = null;
    }
    setTimeout(() => {
      createWaveSurferForLiveVisualizer();
      record.startRecording().then(() => {
        recordingState = PlayActionState.RUNNING;
        isRecordingFinished = false;
        isRecordingUnsaved = true;
      });
    }, 10);
  }
  function toggleRecording() {
    if (record.isPaused()) {
      record.resumeRecording();
      recordingState = PlayActionState.RUNNING;
      return;
    }
    recordingState = PlayActionState.PAUSED;
    record.pauseRecording();
  }
  function stopRecording() {
    if (record.isRecording() || record.isPaused()) {
      record.stopRecording();
    }
  }

  function cleanup() {
    if (record) {
      if (record.isRecording() || record.isPaused()) {
        record.stopRecording();
      }
      record.unAll();
      record.destroy();
    }
    if (wavesurfer) {
      wavesurfer.destroy();
    }
    recordingState = PlayActionState.NOT_STARTED;
    isRecordingUnsaved = false;
    url = "";
    blobRefernce = null;
    isShowPreview = false;
  }

  function createWaveSurferForLiveVisualizer() {
    if (wavesurfer) {
      wavesurfer.destroy();
    }

    wavesurfer = WaveSurfer.create({
      container: "#audioCaptureLiveVisualizer",
      waveColor: currentColors["aps1"],
      progressColor: currentColors["aps1"],
      cursorColor: currentColors["aps1"],
      barWidth: 1,
      barGap: 2,
      height: "auto"
    });

    record = wavesurfer.registerPlugin(
      RecordPlugin.create({
        scrollingWaveform: true,
        renderRecordedAudio: false,
        scrollingWaveformWindow: 5
      })
    );

    record.on("record-progress", (time: number) => {
      recordingDuration = time / 1000; //time recieved in milliseconds
    });

    record.on("record-end", (blob: Blob) => {
      blobRefernce = blob;
      isRecordingFinished = true;
      onFinish();
    });
  }

  /**
   * An embed hands its recording over before the waveform image is ready, so a
   * discard in between reaches it. Capture waits for the image, since its save
   * removes the waveform.
   */
  async function onFinish() {
    const data = blobRefernce;
    finishedData = data;
    const duration = recordingDuration;
    const waveForm = resolveWaveFormBlob();
    await saveRecording({
      data,
      duration,
      embeddedId: recordedReference,
      thumbnailBlob: embedBlockId ? waveForm : await waveForm
    });
  }

  /**
   * The save can end after this view and its block are gone, so what it needs
   * of them is read before.
   */
  async function saveRecording(
    recording: Omit<IUnsavedRecording, "thumbnailBlob"> & {
      thumbnailBlob?: Blob | Promise<Blob | undefined>;
    }
  ) {
    if (isSavingRecording) return;
    const blockId = embedBlockId;
    const fill = fillEmbed;
    if (
      blockId &&
      captureStore.isSavingEmbedRecording(blockId, recording.data)
    ) {
      return;
    }
    isSavingRecording = true;
    try {
      const result = await captureStore.saveAudioRecording(
        recording.data,
        recording.duration,
        {
          isEmbedContext: accessPoint === ResourceAccessPoint.MARKDOWN_EMBED,
          creationContext,
          embedBlockId: blockId,
          embeddedId: recording.embeddedId,
          fillEmbed: fill,
          thumbnailBlob: recording.thumbnailBlob,
          source: captureSource()
        }
      );
      if (captureStore.isDiscardedRecording(recording.data)) return;
      if (fill) onClear?.();
      else if (result || !unsavedRecording) onSaved?.(result);
    } catch (error) {
      const message = "Recording not saved. Keep this open and try again.";
      if (!captureStore.reportNoteNotStored(error, message)) {
        if (!blockId) throw error;
        logger.error({ at: "AudioCapture.saveRecording", error });
        if (!isUploadFailureShown(error)) toasts.error(message);
      }
      cleanup();
    } finally {
      isSavingRecording = false;
      isRecordingUnsaved = false;
    }
  }

  async function resolveWaveFormBlob() {
    try {
      const blob = await wavesurfer.exportImage("image/jpeg", 0.5, "blob");
      return blob[1] ?? blob[0];
    } catch (error) {
      console.error("Failed to generate waveform:", error);
      return undefined;
    }
  }

  function onGoBack() {
    const shownData = isShowPreview ? undefined : shownRecording?.data;
    if (recordingState !== PlayActionState.NOT_STARTED || shownRecording) {
      confirmationNotification.notify({
        title: "Are you sure you want to go back?",
        message: "You will lose your recording.",
        confirmAction: {
          label: "Go back",
          callback: async () => {
            proceedToGoBack(shownData);
          }
        }
      });
    } else {
      proceedToGoBack();
    }
  }

  /**
   * Gives up the recording of this view only. Another one of the same block is
   * offered next, so the recorder stays open for it.
   */
  function proceedToGoBack(shownData?: Blob) {
    cleanup();
    const data = shownData ?? finishedData;
    if (embedBlockId && data) {
      captureStore.discardEmbedRecording(embedBlockId, data);
    }
    if (!embedBlockId || !unsavedRecording) onClear?.();
  }
</script>

<div class="grid grid-rows-2 h-full w-full">
  <div class="flex w-full">
    {#if isShowPreview}
      <div
        class:hidden={recordingState === PlayActionState.STOPPED ||
          recordingState === PlayActionState.PREVIEWING}
        class="flex flex-col items-center justify-center gap-4 w-full flex-1"
      >
        <div class="flex w-full h-7/10 max-h-96">
          <div
            id="audioCaptureLiveVisualizer"
            class="w-6/12 mt-4"
            style={recordingState !== PlayActionState.RUNNING &&
            recordingState !== PlayActionState.PAUSED
              ? ""
              : "border-right:2px solid " + currentColors["aps1"]}
          ></div>
        </div>
        <p class="text-h1 font-medium text-fgs2 text-center">
          {formatSeconds(recordingDuration, TimeFormat.CLOCK)}
        </p>
      </div>
    {:else if shownRecording}
      <p class="m-auto text-h1 font-medium text-fgs2">
        {formatSeconds(shownRecording.duration, TimeFormat.CLOCK)}
      </p>
    {/if}
  </div>
  {#if $view.isConstrainedWidth || recordingState === PlayActionState.NOT_STARTED}
    <div class="flex flex-col w-full justify-center">
      <div
        class={cn("flex w-full justify-center gap-6 mb-auto", {
          "flex-col-reverse": recordingState === PlayActionState.NOT_STARTED
        })}
      >
        <PlayerControl
          onclick={onGoBack}
          icon="back"
          label={recordingState === PlayActionState.NOT_STARTED
            ? undefined
            : "Go back"}
          tooltip={recordingState === PlayActionState.NOT_STARTED
            ? "Go back"
            : undefined}
          style={ButtonStyle.PLAIN}
        />
        {#if unsavedRecording}
          <PlayerControl
            onclick={() => saveRecording(unsavedRecording)}
            icon="save"
            type={ButtonVariant.PRIMARY}
            label="Save"
            size={Size.lg}
          />
        {:else if savingRecording}
          <p class="m-auto text-b2 text-fgs2">Saving...</p>
        {:else if recordingState === PlayActionState.NOT_STARTED}
          <PlayerControl
            onclick={startRecording}
            icon="microphone"
            type={ButtonVariant.PRIMARY}
            label="Start"
            size={Size.lg}
          />
        {:else if recordingState === PlayActionState.RUNNING}
          <PlayerControl
            onclick={toggleRecording}
            style={ButtonStyle.OUTLINED}
            icon="pause"
            label="Pause"
          />
          <PlayerControl
            onclick={stopRecording}
            type={ButtonVariant.PRIMARY}
            icon="stop"
            label="Finish"
          />
        {:else if recordingState === PlayActionState.PAUSED}
          <PlayerControl onclick={toggleRecording} icon="play" label="Resume" />
          <PlayerControl
            onclick={stopRecording}
            type={ButtonVariant.PRIMARY}
            icon="stop"
            label="Finish"
          />
        {/if}
      </div>
    </div>
  {:else}
    <div class="flex w-full justify-center gap-6">
      <Button
        onclick={onGoBack}
        icon="back"
        style={ButtonStyle.OUTLINED}
        label="Go back"
      />
      {#if recordingState === PlayActionState.RUNNING}
        <Button
          onclick={toggleRecording}
          icon="pause"
          style={ButtonStyle.OUTLINED}
          label="Pause"
        />
        <Button
          onclick={stopRecording}
          type={ButtonVariant.PRIMARY}
          icon="stop"
          label="Finish"
        />
      {:else if recordingState === PlayActionState.PAUSED}
        <Button onclick={toggleRecording} icon="play" label="Resume" />
        <Button
          onclick={stopRecording}
          type={ButtonVariant.PRIMARY}
          icon="stop"
          label="Finish"
        />
      {/if}
    </div>
  {/if}
  {#if error}
    <InlineErrorMessage bind:error />
  {/if}
</div>
