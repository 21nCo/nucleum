import { copyToClipboard } from "@21n/shared-utils/clipboard";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";

/** Copies a note's text and confirms it with a toast; does nothing without text. */
export async function copyTextWithToast(text: string | undefined) {
  if (!text) return;
  await copyToClipboard(text);
  toasts.success("Text copied to clipboard");
}
