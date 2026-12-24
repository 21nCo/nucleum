import { toasts } from "@nucleum/shared-state/notifications/notification.store";

/**
 * Runs a clipboard copy and confirms it with a toast only once it succeeds;
 * shows the failure message when the copy is refused.
 */
export async function copyWithToast(
  copy: () => Promise<void>,
  messages: { success: string; error: string }
) {
  try {
    await copy();
    toasts.success(messages.success);
  } catch {
    toasts.error(messages.error);
  }
}
