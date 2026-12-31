import { writable } from "svelte/store";
import type { NucleumDatafnRuntime } from "./datafn.store";

/** The open DataFn runtime, set and re-exported by `datafn.store`. */
export const datafnRuntime = writable<NucleumDatafnRuntime | null>(null);

/** Whether DataFn reads a public link instead of an account, set by `datafn.store`. */
export const isPublicLinkOpen = writable(false);

const BEFORE_CLOSE_LIMIT_MS = 3_000;

const beforeCloseHandlers = new Set<() => Promise<void>>();

/** Registers work to finish before the DataFn runtime closes, with a time limit. */
export function onBeforeDatafnClose(handler: () => Promise<void>) {
  beforeCloseHandlers.add(handler);
  return () => beforeCloseHandlers.delete(handler);
}

/** Returns the result of `work` or undefined at the deadline. The work itself goes on. */
export async function settleWithin<T>(work: Promise<T>, limitMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, limitMs, undefined);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Runs the registered work, giving up after a few seconds. */
export async function runBeforeDatafnClose() {
  if (beforeCloseHandlers.size === 0) return;
  await settleWithin(
    Promise.allSettled([...beforeCloseHandlers].map((handler) => handler())),
    BEFORE_CLOSE_LIMIT_MS
  );
}
