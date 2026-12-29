import { derived, writable } from "svelte/store";
import view from "@21n/ui/environment/view.store";
import { page } from "$app/stores";
import { resolveFullScreenOverlayPath } from "@nucleum/shell/overlays/full-screen-overlay";
import {
  confirmationNotification,
  toasts
} from "@nucleum/shared-state/notifications/notification.store";

/**
 * Number of modals the modal layer shows. The modal layer updates it together
 * with its own list, so the toast host hand-off never waits for a render.
 */
export const modalLayerOpenCount = writable(0);

/**
 * True while toasts render above an open modal or a full screen view. The modal
 * layer and the top bar both read it, so exactly one toast host is mounted.
 */
export const isToastRaisedAboveModal = derived(
  [toasts, confirmationNotification, view, modalLayerOpenCount, page],
  ([$toasts, $confirmation, $view, $openModalCount, $page]) =>
    shouldRaiseToasts({
      toastCount: $toasts.length,
      openModalCount: $openModalCount,
      isFullScreen: Boolean(
        resolveFullScreenOverlayPath($page.url.searchParams)
      ),
      hasConfirmation: Boolean($confirmation),
      isPortrait: $view.isPortrait
    })
);

/**
 * Element id of the raised toast host. A right-side drawer keeps it live when
 * it makes the app behind it inert, so the toasts stay usable over the drawer.
 */
export const RAISED_TOASTS_ID = "raised-toasts";

/**
 * Decides whether toasts must move above the modal overlay: only in landscape
 * layouts, where toasts live in the top bar that a modal or full screen covers.
 */
export function shouldRaiseToasts({
  toastCount,
  openModalCount,
  isFullScreen = false,
  hasConfirmation,
  isPortrait
}: {
  toastCount: number;
  openModalCount: number;
  isFullScreen?: boolean;
  hasConfirmation: boolean;
  isPortrait: boolean;
}): boolean {
  if (isPortrait || toastCount === 0) return false;
  return openModalCount > 0 || isFullScreen || hasConfirmation;
}
