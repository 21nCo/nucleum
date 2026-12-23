import { copyToClipboard } from "@21n/shared-utils/clipboard";
import { copyWithToast } from "@nucleum/shared-state/notifications/copy-feedback";

/**
 * Copies a note's text and confirms it with a toast, or says it couldn't
 * when the browser refuses; does nothing without text.
 */
export async function copyTextWithToast(text: string | undefined) {
  if (!text) return;
  await copyWithToast(() => copyToClipboard(text), {
    success: "Text copied to clipboard",
    error: "Couldn't copy the text"
  });
}
