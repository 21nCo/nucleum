import { copyToClipboard } from "@21n/shared-utils/clipboard";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";

/**
 * Copies a note's text and confirms it with a toast, or says it couldn't
 * when the browser refuses; does nothing without text.
 */
export async function copyTextWithToast(text: string | undefined) {
  if (!text) return;
  try {
    await copyToClipboard(text);
    toasts.success("Text copied to clipboard");
  } catch {
    toasts.error("Couldn't copy the text");
  }
}
