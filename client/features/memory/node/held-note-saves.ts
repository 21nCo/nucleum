import { get, writable, type Readable } from "svelte/store";
import { compareObjects } from "@21n/shared-utils/obj.utils";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { datafn } from "@nucleum/datafn/datafn.store";
import { sendForAccount } from "@nucleum/datafn/account-bound-saves";
import { isAccountMismatch } from "@nucleum/datafn/resource-error";
import { isRateLimitError, resolveRetryDelay } from "@nucleum/datafn/rate-limit";
import {
  datafnRuntime,
  onBeforeDatafnClose
} from "@nucleum/datafn/runtime-lifecycle";
import { Resource } from "@nucleum/datafn/resource.enum";
import { ReportedSaveError } from "@nucleum/features/records/reported-save-error";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";

/** How long a save waits for the next keystroke. */
export const HELD_SAVE_DELAY_MS = 1_500;

/** The longest a save waits while typing goes on without a pause. */
export const HELD_SAVE_MAX_DELAY_MS = 15_000;

/** The most changes the server takes in one request. */
const MAX_CHANGES_PER_REQUEST = 500;

const FAILED_TOAST_ID = "held-note-saves-failed";

/** Save messages shared by the app-wide warning and calendar note feedback. */
export const noteSaveMessages = {
  retrying: "Changes not saved yet. Trying again...",
  refused: "Some changes could not be saved"
};

/** Refusals that sending the same change again cannot get past. */
const PERMANENT_ERROR_CODES = new Set([
  "CONFLICT",
  "DATAFN_PAYLOAD_TOO_LARGE",
  "DFQL_INVALID",
  "DFQL_UNKNOWN_FIELD",
  "DFQL_UNKNOWN_RELATION",
  "DFQL_UNKNOWN_RESOURCE",
  "DFQL_UNSUPPORTED",
  "FORBIDDEN",
  "LIMIT_EXCEEDED",
  "NOT_FOUND",
  "RELATION_RESTRICTED"
]);

type RelationTarget = { $ref: string } & Record<string, unknown>;

/** One DataFn mutation of a single record, as a table's `mutate` takes it. */
export type NoteMutation = {
  operation: string;
  id: string;
  record?: Record<string, unknown>;
  relations?: Record<string, RelationTarget[]>;
  context?: unknown;
  system?: boolean;
  debounceKey?: string;
  /** Set when the save may wait for more typing; otherwise it is sent at once. */
  debounceMs?: number;
};

type HeldMutation = Omit<NoteMutation, "debounceKey" | "debounceMs"> & {
  resource: Resource;
};

type Waiter = {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

type HeldSave = {
  mutation: HeldMutation;
  waiters: Waiter[];
  isRetry: boolean;
};

type SaveOutcome = { ok: true } | { ok: false; error: unknown };

/**
 * `failing` lasts from a refused save until the server confirms a later one,
 * `refused` while an edit turned down for good may still be on screen.
 */
export type HeldSavesState = "saved" | "saving" | "failing" | "refused";

const state = writable<HeldSavesState>("saved");

/** Whether every held save is confirmed by the server, for views that show it. */
export const heldSavesState: Readable<HeldSavesState> = {
  subscribe: state.subscribe
};

let pending: HeldSave[] = [];
let inFlight: HeldSave[] = [];
/** The fields of edits turned down for good, by record; never their text. */
const refusedFields = new Set<string>();
let namespace: string | undefined;
let heldSince = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let failedAttempts = 0;
let sending = Promise.resolve();
let isFlushRequested = false;
let isInstalled = false;

/** For each read under way, the changes confirmed since it started. */
const openReads = new Set<HeldSave[]>();

/**
 * Whether changes are held here rather than by DataFn: without offline storage,
 * and until the changes held so far are saved.
 */
export function isHoldingSaves() {
  return (
    get(datafnRuntime)?.mode === "sync-direct" ||
    pending.length > 0 ||
    inFlight.length > 0
  );
}

function tableOf(resource: Resource): ReturnType<typeof datafn.table> {
  return resource === Resource.node ? datafn.node : datafn.table(resource);
}

/**
 * Saves a change of a note, title or property. Without offline storage DataFn
 * sends every change at once and drops the ones the server refuses, so here
 * they are held, combined with the other waiting changes into one request, and
 * sent again until the server confirms them. The promise settles then, or when
 * the server turns the change down for good. With offline storage DataFn does
 * all of this itself and the change goes straight to it.
 */
export async function saveNoteMutation(
  resource: Resource,
  mutation: NoteMutation
): Promise<unknown> {
  if (!isHoldingSaves()) return tableOf(resource).mutate(mutation);
  return hold(resource, mutation);
}

/** {@link saveNoteMutation} for several changes that belong together. */
export async function saveNoteMutations(
  resource: Resource,
  mutations: NoteMutation[]
): Promise<unknown> {
  if (!isHoldingSaves()) return tableOf(resource).mutate(mutations);
  return Promise.all(mutations.map((mutation) => hold(resource, mutation)));
}

/**
 * Sends the waiting changes now, such as when a note closes. While saves are
 * being refused they keep waiting for the next attempt.
 */
export function flushHeldSaves() {
  if (isFailing()) return;
  requestSend();
}

/** Lays the changes the server may not have yet over records read from it. */
export type HeldChanges = {
  apply<T extends { id: unknown }>(record: T): T;
  /** The blocks among `ids` whose creation is not saved yet. */
  unsavedBlocks(ids: string[]): Record<string, unknown>[];
};

/**
 * Reads notes with the waiting changes sent first, and gives `read` the ones
 * that may still be missing from the answer. Without them a note reopened
 * while its saves are refused would show, and then save, its older text. The
 * changes are looked up when they are applied, so an edit made or confirmed
 * while the read is under way wins over the older one it replaced.
 */
export async function readWithHeldChanges<T>(
  read: (held: HeldChanges) => Promise<T>
): Promise<T> {
  if (isHoldingSaves()) {
    flushHeldSaves();
    await untilSendSettles();
  }
  const confirmed: HeldSave[] = [];
  const resolveChanges = () => {
    const changes = [...confirmed];
    [...inFlight, ...pending].forEach((save) => combine(changes, save));
    return changes.map((save) => save.mutation);
  };
  openReads.add(confirmed);
  try {
    return await read({
      apply(record) {
        return resolveChanges()
          .filter((change) => change.id === String(record.id))
          .reduce(applyChange, record);
      },
      unsavedBlocks(ids) {
        return resolveChanges().flatMap((change) =>
          change.operation === "insert" && ids.includes(change.id)
            ? [{ ...change.record }]
            : []
        );
      }
    });
  } finally {
    openReads.delete(confirmed);
  }
}

/** The latest value of a property that is not saved yet, if there is one. */
export function findHeldPropertyValue(recordId: string, propertyId: string) {
  return [...inFlight, ...pending]
    .filter(({ mutation }) => mutation.id === recordId)
    .flatMap(({ mutation }) => mutation.relations?.propertyValues ?? [])
    .filter((target) => target.$ref === propertyId)
    .at(-1);
}

function applyChange<T extends { id: unknown }>(
  record: T,
  change: HeldMutation
): T {
  const next: T = { ...record, ...change.record };
  const targets = change.relations?.propertyValues;
  if (!targets) return next;
  const refs = new Set(targets.map((target) => target.$ref));
  const values = (record as { propertyValues?: { id: unknown }[] })
    .propertyValues;
  return {
    ...next,
    propertyValues: [
      ...(values ?? []).filter((value) => !refs.has(String(value.id))),
      ...targets.map(({ $ref, ...value }) => ({ ...value, id: $ref }))
    ]
  };
}

function fieldsOf({ record, relations }: HeldMutation) {
  const targets = Object.values(relations ?? {}).flat();
  return [
    ...Object.keys(record ?? {}).filter((field) => field !== "id"),
    ...targets.map((target) => target.$ref)
  ];
}

/**
 * Stops asking before the page closes over edits of a record that were turned
 * down for good, once no editor shows them any more. Without `fields`, all.
 */
export function forgetRefusedEdits(id: string, fields?: string[]) {
  refusedFields.forEach((key) => {
    const isForgotten = fields
      ? fields.some((field) => key === `${id}|${field}`)
      : key.startsWith(`${id}|`);
    if (isForgotten) refusedFields.delete(key);
  });
  publishState();
}

function isFailing() {
  return failedAttempts > 0;
}

function hold(resource: Resource, input: NoteMutation) {
  install();
  namespace = get(datafnRuntime)?.namespace ?? namespace;
  const { debounceKey: _key, debounceMs, ...mutation } = input;
  if (mutation.operation === "trash") forgetRefusedEdits(mutation.id);
  return new Promise<unknown>((resolve, reject) => {
    if (pending.length === 0) heldSince = Date.now();
    const isChanged = combine(pending, {
      mutation: { ...mutation, resource },
      waiters: [{ resolve, reject }],
      isRetry: false
    });
    publishState();
    if (!debounceMs) {
      flushHeldSaves();
      return;
    }
    if (isChanged) scheduleHeldSend();
  });
}

function scheduleHeldSend() {
  if (isFailing()) return;
  const longest = heldSince + HELD_SAVE_MAX_DELAY_MS - Date.now();
  schedule(Math.min(HELD_SAVE_DELAY_MS, Math.max(0, longest)));
}

function schedule(delay: number) {
  clearTimeout(timer);
  timer = setTimeout(requestSend, delay);
}

/**
 * Adds a newer save to a list, into the waiting save of the same record when
 * there is one, with the newer values winning. Saves of one record keep their
 * order around any change they cannot be folded into, such as a deletion.
 * Returns whether the list now holds other values than before.
 */
function combine(list: HeldSave[], next: HeldSave) {
  for (let index = list.length - 1; index >= 0; index--) {
    const older = list[index];
    if (
      older.mutation.id !== next.mutation.id ||
      older.mutation.resource !== next.mutation.resource
    ) {
      continue;
    }
    const mutation = foldMutations(older.mutation, next.mutation);
    if (mutation) {
      const isChanged = !compareObjects(older.mutation, mutation);
      list[index] = {
        mutation,
        waiters: [...older.waiters, ...next.waiters],
        isRetry: older.isRetry || next.isRetry
      };
      return isChanged;
    }
    if (!["merge", "relate"].includes(older.mutation.operation)) break;
  }
  list.push(next);
  return true;
}

function foldMutations(
  older: HeldMutation,
  newer: HeldMutation
): HeldMutation | undefined {
  const isMergeInto =
    newer.operation === "merge" &&
    (older.operation === "merge" || older.operation === "insert");
  const isRelate =
    newer.operation === "relate" && older.operation === "relate";
  if (!isMergeInto && !isRelate) return undefined;
  const folded = { ...older };
  if (newer.context !== undefined) folded.context = newer.context;
  if (!newer.system) delete folded.system;
  if (isMergeInto) folded.record = { ...older.record, ...newer.record };
  if (isRelate) {
    folded.relations = { ...older.relations };
    for (const [name, targets] of Object.entries(newer.relations ?? {})) {
      const refs = new Set(targets.map((target) => target.$ref));
      const kept = (older.relations?.[name] ?? []).filter(
        (target) => !refs.has(target.$ref)
      );
      folded.relations[name] = [...kept, ...targets];
    }
  }
  return folded;
}

function requestSend() {
  if (inFlight.length > 0) {
    isFlushRequested = true;
    return;
  }
  sending = sendPending();
}

/**
 * Sends everything that waits as one request. Only one request is under way at
 * a time, and changes it could not save go back under the newer ones, so an
 * earlier attempt never overwrites a later edit.
 */
async function sendPending() {
  clearTimeout(timer);
  isFlushRequested = false;
  if (pending.length === 0) return;
  if (!isAccountOpen(namespace)) return;
  const batch = pending.slice(0, MAX_CHANGES_PER_REQUEST);
  const sentNamespace = namespace;
  inFlight = batch;
  pending = pending.slice(MAX_CHANGES_PER_REQUEST);
  isFlushRequested = pending.length > 0;
  const outcomes = await sendBatch(batch, sentNamespace);
  if (namespace !== sentNamespace || inFlight !== batch) return;
  inFlight = [];
  settleBatch(batch, outcomes);
}

function settleBatch(batch: HeldSave[], outcomes: SaveOutcome[]) {
  const unsaved: HeldSave[] = [];
  let retryError: unknown;
  let shouldRetry = false;
  let isAnyRefused = false;
  batch.forEach((save, index) => {
    const outcome = outcomes[index];
    if (outcome.ok) {
      openReads.forEach((confirmed) => combine(confirmed, save));
      forgetRefusedEdits(save.mutation.id, fieldsOf(save.mutation));
      save.waiters.forEach((waiter) => waiter.resolve(undefined));
      return;
    }
    if (isAlreadyInserted(save, outcome.error)) {
      unsaved.push({
        ...save,
        mutation: { ...save.mutation, operation: "merge" }
      });
      return;
    }
    if (isPermanentError(outcome.error)) {
      isAnyRefused = true;
      fieldsOf(save.mutation).forEach((field) =>
        refusedFields.add(`${save.mutation.id}|${field}`)
      );
      logger.error({ at: "heldNoteSaves.refused", error: outcome.error });
      const reported = new ReportedSaveError("The change was refused");
      save.waiters.forEach((waiter) => waiter.reject(reported));
      return;
    }
    retryError = outcome.error;
    shouldRetry = true;
    unsaved.push({ ...save, isRetry: true });
  });
  if (isAnyRefused) toasts.error(noteSaveMessages.refused);
  if (unsaved.length > 0) {
    const newer = pending;
    pending = unsaved;
    newer.forEach((save) => combine(pending, save));
  }
  if (shouldRetry) {
    failedAttempts += 1;
    schedule(resolveRetryDelay(retryError, failedAttempts));
  } else {
    failedAttempts = 0;
    if (unsaved.length > 0 || isFlushRequested) schedule(0);
    else if (pending.length > 0) scheduleHeldSend();
  }
  publishState();
}

/**
 * An insert sent again after a lost answer may already be stored; it then only
 * needs the changes made since.
 */
function isAlreadyInserted(save: HeldSave, error: unknown) {
  const { code, path } = (error ?? {}) as { code?: unknown; path?: unknown };
  return (
    save.isRetry &&
    save.mutation.operation === "insert" &&
    code === "CONFLICT" &&
    path === "id"
  );
}

function isPermanentError(error: unknown) {
  return PERMANENT_ERROR_CODES.has(
    String((error as { code?: unknown } | null | undefined)?.code)
  );
}

/** Refusals of the moment, which say nothing about the changes themselves. */
function isTransientError(error: unknown) {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return (
    code === undefined ||
    code === "TRANSPORT_ERROR" ||
    isAccountMismatch(error) ||
    isRateLimitError(error)
  );
}

function isAccountOpen(expected: string | undefined) {
  return get(datafnRuntime)?.namespace === expected;
}

/**
 * Sends changes as one request. When the server refuses them over their
 * content, each half is sent by itself, so that only the change at fault stays
 * unsaved; an error the server does not explain gets one more try as a whole
 * first. Nothing more is sent once the account the changes belong to closes.
 */
async function sendBatch(
  batch: HeldSave[],
  account: string | undefined
): Promise<SaveOutcome[]> {
  let error: unknown;
  if (account !== undefined && isAccountOpen(account)) {
    try {
      const ids = batch.map(({ mutation }) => mutation.id);
      const result = await sendForAccount(account, ids, () => mutate(batch));
      return batch.map((_, index) =>
        resolveOutcome(Array.isArray(result) ? result[index] : result)
      );
    } catch (refusal) {
      error = refusal;
    }
  }
  const isSplit =
    batch.length > 1 &&
    !isTransientError(error) &&
    (isPermanentError(error) || isFailing());
  if (!isSplit) return batch.map(() => ({ ok: false, error }));
  const middle = Math.ceil(batch.length / 2);
  const rest = batch.slice(middle);
  const outcomes = await sendBatch(batch.slice(0, middle), account);
  const stop = outcomes.find(
    (outcome) => !outcome.ok && isTransientError(outcome.error)
  );
  return [
    ...outcomes,
    ...(stop ? rest.map(() => stop) : await sendBatch(rest, account))
  ];
}

function mutate(batch: HeldSave[]) {
  return datafn.mutate(
    batch.map(({ mutation }) => ({
      ...mutation,
      version: tableOf(mutation.resource).version
    }))
  );
}

function resolveOutcome(result: unknown): SaveOutcome {
  const value = result as
    | { ok?: unknown; error?: unknown; errors?: unknown[] }
    | null
    | undefined;
  if (value && value.ok !== false) return { ok: true };
  return { ok: false, error: value?.error ?? value?.errors?.[0] };
}

function publishState() {
  const next: HeldSavesState = isFailing()
    ? "failing"
    : pending.length > 0 || inFlight.length > 0
      ? "saving"
      : refusedFields.size > 0
        ? "refused"
        : "saved";
  state.set(next);
  if (next === "failing" && isAccountOpen(namespace)) {
    toasts.trigger({
      id: FAILED_TOAST_ID,
      type: AlertType.ERROR,
      message: noteSaveMessages.retrying,
      isNonDismissable: true,
      isPersistent: true
    });
  } else {
    toasts.dismiss(FAILED_TOAST_ID);
  }
}

/** Waits until every save is confirmed or the current attempt is refused. */
async function untilSendSettles() {
  while (inFlight.length > 0) {
    await sending;
    if (isFailing()) return;
    if (isFlushRequested) requestSend();
  }
}

async function sendBeforeRuntimeCloses() {
  flushHeldSaves();
  await untilSendSettles();
}

/** Drops what belongs to an account that is no longer open. */
function discard() {
  const dropped = [...inFlight, ...pending];
  pending = [];
  inFlight = [];
  refusedFields.clear();
  failedAttempts = 0;
  isFlushRequested = false;
  clearTimeout(timer);
  const error = new ReportedSaveError("The account changed");
  dropped.forEach((save) =>
    save.waiters.forEach((waiter) => waiter.reject(error))
  );
  publishState();
}

function onRuntimeChange(runtime: { namespace: string } | null) {
  if (get(state) === "saved") return;
  if (!runtime) {
    clearTimeout(timer);
    toasts.dismiss(FAILED_TOAST_ID);
    return;
  }
  if (runtime.namespace !== namespace) {
    discard();
    return;
  }
  schedule(0);
}

function install() {
  if (isInstalled) return;
  isInstalled = true;
  datafnRuntime.subscribe(onRuntimeChange);
  onBeforeDatafnClose(sendBeforeRuntimeCloses);
  if (typeof window === "undefined") return;
  document.addEventListener("focusout", flushHeldSaves);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushHeldSaves();
  });
  window.addEventListener("pagehide", flushHeldSaves);
  window.addEventListener("beforeunload", (event) => {
    if (get(state) !== "saved") event.preventDefault();
  });
}
