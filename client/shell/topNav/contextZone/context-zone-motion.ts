import type { TransitionConfig } from "svelte/transition";
import { cubicOut } from "svelte/easing";
import { isReducedMotion } from "@nucleum/shell/topNav/panel-action-motion";

/** Duration of the swap when the top bar shows another page or item. */
export const CONTEXT_SWAP_MS = 180;

/**
 * Brings in the context zone's new title or controls when the shown page or
 * item changes, such as stepping through a space's side nav: a short fade
 * with a slight rise. Off when the system asks to reduce motion.
 */
export function contextSwap(_node: Element): TransitionConfig {
  if (isReducedMotion()) return { duration: 0 };
  return {
    duration: CONTEXT_SWAP_MS,
    easing: cubicOut,
    css: (t) => `opacity: ${t}; transform: translateY(${(1 - t) * 4}px);`
  };
}
