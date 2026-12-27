<script module lang="ts">
  import { SvelteMap } from "svelte/reactivity";

  const submittedDrafts = new SvelteMap<
    string | undefined,
    { note: string; isSending: boolean }
  >();
</script>

<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonVariant } from "@21n/ui/elements/button/button.type";
  import TextArea from "@21n/ui/elements/input/TextArea.svelte";
  import { copyToClipboard } from "@21n/shared-utils/clipboard";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import account from "@nucleum/client/runtime/account/account.store";
  import {
    MAX_DIAGNOSTICS_NOTE_LENGTH,
    sendDiagnosticReport
  } from "@nucleum/client/runtime/account/diagnostics-transport";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";
  import { onMount } from "svelte";
  import {
    buildDiagnosticReport,
    resolveStorageEstimate
  } from "@nucleum/surfaces/help/diagnostics/diagnostic-report";

  let isCopyInProgress = $state(false);
  let owner = $state(account.get()?.userId);
  let unsentNote = $state("");
  const draft = $derived(submittedDrafts.get(owner));
  const note = $derived(draft?.note ?? unsentNote);
  let storageEstimate: string | undefined = $state();
  const extraNoteLength = $derived(note.length - MAX_DIAGNOSTICS_NOTE_LENGTH);

  onMount(() => {
    let isActive = true;
    const unsubscribe = account.subscribe((current) => {
      if (owner === current?.userId) return;
      owner = current?.userId;
      unsentNote = "";
    });
    void resolveStorageEstimate().then((estimate) => {
      if (isActive) storageEstimate = estimate;
    });
    return () => {
      isActive = false;
      unsubscribe();
    };
  });

  function updateNote(value: string) {
    if (draft?.isSending) return;
    if (!draft) unsentNote = value;
    else if (value) submittedDrafts.set(owner, { note: value, isSending: false });
    else submittedDrafts.delete(owner);
  }

  /**
   * Copies the diagnostic report. The report is built and the clipboard write
   * starts synchronously in the click handler, because WebKit drops user
   * activation across an await.
   */
  async function copyDiagnostics() {
    isCopyInProgress = true;
    try {
      const report = buildDiagnosticReport(storageEstimate, new Date());
      await copyToClipboard(report);
      toasts.success("Diagnostic information copied to the clipboard");
    } catch (error) {
      logger.error({ at: "Troubleshoot.copyDiagnostics", error });
      toasts.error("Unable to copy diagnostic information");
    } finally {
      isCopyInProgress = false;
    }
  }

  /**
   * Sends the report Copy produces, with the note as typed. The note is
   * cleared once it is sent and stays after a failure.
   */
  async function sendDiagnostics() {
    if (draft?.isSending || extraNoteLength > 0) return;
    const submittedBy = owner;
    const submittedNote = note;
    submittedDrafts.set(submittedBy, { note: submittedNote, isSending: true });
    unsentNote = "";
    let isSent = false;
    try {
      const result = await sendDiagnosticReport({
        report: buildDiagnosticReport(storageEstimate, new Date()),
        product: $appStore.product,
        environment: $appStore.env || "unknown",
        appVersion: $appStore.version || "unknown",
        note: submittedNote
      });
      if (result === "sent") {
        isSent = true;
        toasts.success("Diagnostic information sent");
      } else if (result === "offline") {
        toasts.error("Unable to send diagnostic information while offline");
      } else if (result === "rate-limited") {
        toasts.error("Too many reports sent. Try again in an hour");
      } else {
        toasts.error("Unable to send diagnostic information");
      }
    } catch (error) {
      logger.error({ at: "Troubleshoot.sendDiagnostics", error });
      toasts.error("Unable to send diagnostic information");
    } finally {
      if (isSent || !submittedNote) submittedDrafts.delete(submittedBy);
      else {
        submittedDrafts.set(submittedBy, {
          note: submittedNote,
          isSending: false
        });
      }
    }
  }
</script>

<div class="flex flex-col gap-6 w-full max-w-xl" data-testid="troubleshoot">
  <div class="flex items-center justify-between gap-6">
    <div class="flex flex-col gap-1">
      <div class="text-b1 text-fgs1">Copy diagnostic information</div>
      <div class="text-b3 text-fgs3">
        App version, device, sync status and appearance. Paste it into a support
        conversation. It does not include your account details or content.
      </div>
    </div>
    <Button
      label="Copy"
      icon="copy"
      type={ButtonVariant.SECONDARY}
      isLoading={isCopyInProgress}
      onclick={copyDiagnostics}
      testId="copy-diagnostic-information"
    />
  </div>
  <div class="flex flex-col gap-3">
    <div class="flex items-center justify-between gap-6">
      <div class="flex flex-col gap-1">
        <div class="text-b1 text-fgs1">Send diagnostic information</div>
        <div class="text-b3 text-fgs3">
          Sends the same information to the 21n team.
        </div>
      </div>
      <Button
        label="Send"
        icon="share"
        type={ButtonVariant.SECONDARY}
        isLoading={draft?.isSending}
        isDisabled={extraNoteLength > 0}
        onclick={sendDiagnostics}
        testId="send-diagnostic-information"
      />
    </div>
    <div class="flex flex-col gap-1 ph-no-capture" spellcheck="false">
      <TextArea
        bind:value={() => note, updateNote}
        placeholder="Add a note (optional)"
        rows={3}
        isDisabled={draft?.isSending}
      />
      <div class="text-b3 text-fgs3">
        Your note is sent exactly as you type it, including any personal details
        in it.
      </div>
      <div class="text-b3 text-ars1" role="status">
        {#if extraNoteLength > 0}
          The note is {extraNoteLength.toLocaleString("en-US")} over the limit of
          {MAX_DIAGNOSTICS_NOTE_LENGTH.toLocaleString("en-US")} characters. Shorten
          it to send.
        {/if}
      </div>
    </div>
  </div>
  <div class="flex items-center justify-between gap-6">
    <div class="flex flex-col gap-1">
      <div class="text-b1 text-fgs1">Diagnostics</div>
      <div class="text-b3 text-fgs3">
        Detailed device, storage and sync state, local data consoles and logging
        controls.
      </div>
    </div>
    <Button
      label="Open"
      icon="chevright"
      type={ButtonVariant.SECONDARY}
      onclick={() => requireCommandHost().runAction("diagnostics")}
      testId="open-diagnostics"
    />
  </div>
</div>
