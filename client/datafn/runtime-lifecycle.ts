import { writable } from "svelte/store";
import type { NucleumDatafnMode } from "./runtime-policy";

/** The DataFn runtime that is open: whose data it holds and how it saves. */
export type OpenDatafnRuntime = { namespace: string; mode: NucleumDatafnMode };

/** The open runtime, or null while none is; `datafn.store` keeps it current. */
export const openDatafnRuntime = writable<OpenDatafnRuntime | null>(null);

const BEFORE_CLOSE_LIMIT_MS = 3_000;

const beforeCloseHandlers = new Set<() => Promise<void>>();

/**
 * Registers work that must reach the server before the DataFn runtime closes,
 * such as on sign-out. Closing waits for it for a few seconds at most.
 */
export function onBeforeDatafnClose(handler: () => Promise<void>) {
  beforeCloseHandlers.add(handler);
  return () => beforeCloseHandlers.delete(handler);
}

/** Runs the registered work, giving up after a few seconds. */
export async function runBeforeDatafnClose() {
  if (beforeCloseHandlers.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled([...beforeCloseHandlers].map((handler) => handler())),
    new Promise((resolve) => {
      timer = setTimeout(resolve, BEFORE_CLOSE_LIMIT_MS);
    })
  ]);
  clearTimeout(timer);
}
