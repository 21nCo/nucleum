import {
  resolveDialogOnFront,
  resolveModalOnFront
} from "@21n/ui/actions/interaction-dom";
import { hasAriaModalOnFront } from "@nucleum/shell/shortcuts/front-layer";

/**
 * Follows the open state of a popover anchored on `anchor`. The popover
 * action reports it with a "change" event that does not bubble, which a
 * Svelte `onchange` attribute (delegated to the document) never receives, so
 * it is listened to on the anchor itself. Returns the cleanup.
 */
export function listenPopoverOpen(
  anchor: HTMLElement,
  onOpenChange: (isOpen: boolean) => void
) {
  const onChange = (event: Event) =>
    onOpenChange(
      (event as CustomEvent<{ open?: boolean }>).detail?.open ?? false
    );
  anchor.addEventListener("change", onChange);
  return () => anchor.removeEventListener("change", onChange);
}

/**
 * While a popover is open, Escape closes it, unless something already
 * handled the key or a modal or dialog opened over the page holds it.
 * Returns the cleanup.
 */
export function closePopoverOnEscape(onClose: () => void) {
  const onKeydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (resolveModalOnFront() || resolveDialogOnFront() || hasAriaModalOnFront())
      return;
    event.preventDefault();
    onClose();
  };
  window.addEventListener("keydown", onKeydown);
  return () => window.removeEventListener("keydown", onKeydown);
}
