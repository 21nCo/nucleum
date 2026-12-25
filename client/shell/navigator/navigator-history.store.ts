import { get, writable } from "svelte/store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { datafn, datafnRuntime } from "@nucleum/datafn/datafn.store";
import { isSignedOut } from "@nucleum/datafn/signed-out";
import { logger } from "@nucleum/client/runtime/logging/logger";
import {
  createNavigatorHistory,
  normalizeNavigatorHistory,
  recordNavigatorVisit,
  type NavigatorHistory,
  type NavigatorHistoryVisit
} from "@nucleum/shell/navigator/navigator-history";
import { createNavigatorHistoryWriter } from "@nucleum/shell/navigator/navigator-history-writer";

const FLUSH_DELAY_MS = 1500;
const FLUSH_MAX_WAIT_MS = 10000;
const SIGN_OUT_LIMIT_MS = 3000;
const RETRY_BASE_DELAY_MS = 2000;
const RETRY_MAX_DELAY_MS = 60000;

type HistorySignal = ReturnType<typeof datafn.kv.signal<NavigatorHistory>>;

const historyLocal = writable<NavigatorHistory>(createNavigatorHistory());
let historySignal: HistorySignal | undefined;
let stopFollowing: (() => void) | undefined;
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let firstQueuedAt: number | undefined;
let nextFlushAt = 0;
let failedFlushes = 0;

function currentNamespace() {
  return get(datafnRuntime)?.namespace ?? null;
}

/** Whether data goes straight to the server, without offline storage. */
function isDirect() {
  return get(datafnRuntime)?.mode === "sync-direct";
}

const writer = createNavigatorHistoryWriter({
  namespace: currentNamespace,
  read: () => datafn.kv.get(Resource.navigatorHistory),
  write: async (history) => {
    const runtime = get(datafnRuntime);
    if (isDirect() && runtime && isSignedOut(runtime.namespace)) return false;
    const result = await datafn.kv.set(Resource.navigatorHistory, history);
    if (!result.ok) {
      logger.error({ at: "navigatorHistory.flush", error: result.error });
    } else if (isDirect() && get(datafnRuntime) === runtime) {
      stopFollowing?.();
      stopFollowing = undefined;
    }
    return result.ok;
  },
  now: () => Date.now()
});

function showStored(value: unknown) {
  historyLocal.set(writer.applyPending(normalizeNavigatorHistory(value)));
}

/**
 * Follows the stored history. Without offline storage only this window's saves
 * change it, each at the cost of a read, so it is followed until the first save.
 */
function ensureSignal() {
  if (historySignal) return historySignal;
  const signal = datafn.kv.signal<NavigatorHistory>(Resource.navigatorHistory, {
    defaultValue: createNavigatorHistory(),
    cache: { keepAlive: true }
  });
  historySignal = signal;
  stopFollowing = signal.subscribe(showStored);
  let namespace = currentNamespace();
  let shownNamespace = namespace;
  datafnRuntime.subscribe((runtime) => {
    const nextNamespace = runtime?.namespace ?? null;
    if (nextNamespace === namespace) return;
    namespace = nextNamespace;
    writer.retainCurrentNamespace();
    if (namespace === null) return;
    stopFollowing ??= signal.subscribe(showStored);
    if (namespace !== shownNamespace)
      showStored(signal.loading ? undefined : signal.get());
    shownNamespace = namespace;
    if (writer.pendingCount() > 0) scheduleFlush();
  });
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flushNavigatorHistory);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushNavigatorHistory();
    });
  }
  return historySignal;
}

function setFlushTimer(delay: number) {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(flushNavigatorHistory, delay);
}

/** Without offline storage, visits after a saved one wait for the next save time. */
function scheduleFlush() {
  const now = performance.now();
  firstQueuedAt ??= now;
  if (isDirect() && failedFlushes === 0) {
    const due = Math.max(firstQueuedAt + FLUSH_DELAY_MS, nextFlushAt);
    return setFlushTimer(due - now);
  }
  setFlushTimer(
    Math.max(
      0,
      Math.min(FLUSH_DELAY_MS, firstQueuedAt + FLUSH_MAX_WAIT_MS - now)
    )
  );
}

function scheduleRetry() {
  if (writer.pendingCount() === 0 || currentNamespace() === null) return;
  failedFlushes++;
  setFlushTimer(
    Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (failedFlushes - 1))
  );
}

/**
 * Writes batched visits on top of the stored history read from DataFn KV. A failed
 * write is retried with a growing delay while visits remain queued. Resolves to
 * true when visits were saved.
 */
function flushNavigatorHistory() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = undefined;
  firstQueuedAt = undefined;
  if (writer.pendingCount() === 0 || !historySignal) return;
  nextFlushAt = performance.now() + FLUSH_MAX_WAIT_MS;
  return writer
    .flush()
    .then((result) => {
      if (!result) {
        scheduleRetry();
        return;
      }
      failedFlushes = 0;
      if (result.namespace !== currentNamespace()) return;
      historyLocal.set(writer.applyPending(result.history));
      return true;
    })
    .catch((error) => {
      logger.error({ at: "navigatorHistory.flush", error });
      scheduleRetry();
    });
}

/**
 * Frequency-ranked history of opened resources and page views, persisted in the
 * `navigatorHistory` DataFn KV record. Visits are batched before being written.
 */
export const navigatorHistory = {
  subscribe(run: (value: NavigatorHistory) => void) {
    ensureSignal();
    return historyLocal.subscribe(run);
  },
  get() {
    ensureSignal();
    return get(historyLocal);
  },
  /** Records an opened resource, counting the record it was opened from. */
  recordResource(id: string, origin?: string) {
    navigatorHistory.record({ id, kind: "resource", at: Date.now(), origin });
  },
  /** Records a visited page path such as `calendar/classic/year`. */
  recordPage(path: string) {
    navigatorHistory.record({ id: path, kind: "page", at: Date.now() });
  },
  record(visit: NavigatorHistoryVisit) {
    ensureSignal();
    const current = get(historyLocal);
    const next = recordNavigatorVisit(current, visit);
    if (next === current) return;
    writer.add(visit);
    historyLocal.set(next);
    scheduleFlush();
  },
  /** Saves until no visit waits or a save fails, for at most three seconds. */
  async saveBeforeSignOut() {
    let isOver = !isDirect();
    const saveAll = async () => {
      while (!isOver && (await flushNavigatorHistory()));
    };
    const limit = new Promise((resolve) => {
      setTimeout(resolve, SIGN_OUT_LIMIT_MS);
    });
    await Promise.race([saveAll(), limit]);
    isOver = true;
  }
};
