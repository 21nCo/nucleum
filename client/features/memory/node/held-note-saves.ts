import { get, writable, type Readable } from "svelte/store";
import { compareObjects } from "@21n/shared-utils/obj.utils";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { authClient } from "@nucleum/client/runtime/account/auth";
import { datafn } from "@nucleum/datafn/datafn.store";
import { isAccountMismatch } from "@nucleum/datafn/resource-error";
import { KEEPALIVE_LIMIT_BYTES } from "@nucleum/datafn/page-close-fetch";
import { isRateLimitError, resolveRetryDelay } from "@nucleum/datafn/rate-limit";
import {
  datafnRuntime,
  isPublicLinkOpen,
  onBeforeDatafnClose,
  settleWithin
} from "@nucleum/datafn/runtime-lifecycle";
import { Resource } from "@nucleum/datafn/resource.enum";
import {
  ChangedElsewhereError,
  RefusedSaveError,
  ReportedSaveError
} from "@nucleum/features/records/reported-save-error";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import { normalizePropertyRows } from "@nucleum/features/collections/collection.utils";

/** How long a save waits for the next keystroke. */
export const HELD_SAVE_DELAY_MS = 1_500;

/** The longest a save waits while typing goes on without a pause. */
export const HELD_SAVE_MAX_DELAY_MS = 15_000;

/** The longest opening a note waits for a save under way; a later answer about the session counts as late. */
export const READ_WAIT_LIMIT_MS = 3_000;

/** The most changes the server takes in one request. */
const MAX_CHANGES_PER_REQUEST = 500;

/** The most bytes of a paste sent as one transaction, below the 5 MiB the server takes. */
const MAX_TRANSACTION_BYTES = 4 * 1024 * 1024;

/** The most records the server returns for one query. */
const MAX_RECORDS_PER_READ = 100;

/** The highest change number the server can store. */
const LAST_CURSOR = "2147483647";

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

/** Left out of the comparison: the server omits a relation's own field, and `mdParent` decides the parents. */
const UNCOMPARED_FIELDS = new Set(["file", "parent", "parentPath"]);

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
  atomicGroup?: string;
  /** The receipt of a pasted change, kept only while the change stays the same. */
  mutationId?: string;
  /** Sent again once since a refusal although the session is valid; the next such refusal is final. */
  isReplayed?: boolean;
};

type SaveOutcome = { ok: true } | { ok: false; error: unknown; isReplay?: boolean };

/** `failing` means retry scheduled, `refused` means unsaved edits remain visible. */
export type HeldSavesState = "saved" | "saving" | "failing" | "refused";

const state = writable<HeldSavesState>("saved");

/** Whether every held save is confirmed by the server, for views that show it. */
export const heldSavesState: Readable<HeldSavesState> = {
  subscribe: state.subscribe
};

let pending: HeldSave[] = [];
let inFlight: HeldSave[] = [];
/** Edits turned down for good, by record and field, so a note opened again still shows them. */
const refusedEdits = new Map<string, HeldMutation>();
/** What edits are based on: by record and field, the value last read or saved, and those sent since that may have arrived. */
const knownValues = new Map<string, string[]>();
/** Whether another tab signed in to another account, whose records are then read here. */
let isOtherSignedIn = false;
/** Records shown as that account has them although an edit waits here: typing there must not change the edit. */
const coveredRecords = new Set<string>();
/** The runtime last open: edits typed while it is replaced wait for the next one. */
let lastRuntime: { mode: string; namespace: string } | undefined;
datafnRuntime.subscribe((runtime) => {
  if (runtime && runtime.namespace !== lastRuntime?.namespace) {
    knownValues.clear();
    coveredRecords.clear();
    isOtherSignedIn = false;
  }
  lastRuntime = runtime ?? lastRuntime;
});
let namespace: string | undefined;
let heldSince = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let failedAttempts = 0;
let sending = Promise.resolve();
let isFlushRequested = false;
let isInstalled = false;
/** On from a lost connection or session until nothing waits: each edit is compared before it is sent. */
let isComparing = false;
/** Counts held edits and notes each record's last one, so a read that waited long can tell that it lacks some. */
let editCount = 0;
const lastEdits = new Map<string, number>();

/** For each read under way, the changes confirmed since it started. */
const openReads = new Set<HeldSave[]>();

/** Holds new edits in direct mode and keeps outstanding edits in order; a public link takes its own at once. */
export function isHoldingSaves() {
  if (get(isPublicLinkOpen)) return false;
  return (
    lastRuntime?.mode === "sync-direct" ||
    pending.length > 0 ||
    inFlight.length > 0
  );
}

/** Whether note writes use the account server without a local copy. */
export function isSavingNotesDirectly() {
  return lastRuntime?.mode === "sync-direct" && !get(isPublicLinkOpen);
}

function tableOf(resource: Resource): ReturnType<typeof datafn.table> {
  return resource === Resource.node ? datafn.node : datafn.table(resource);
}

/** Batches and retries direct-mode edits until confirmed or permanently refused. */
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

/** Whether a paste is small enough, in steps and in bytes, for a single transaction. */
export function fitsInTransaction(mutations: NoteMutation[]) {
  return mutations.length <= MAX_CHANGES_PER_REQUEST &&
    new TextEncoder().encode(JSON.stringify(mutations)).byteLength <= MAX_TRANSACTION_BYTES;
}

/** Enqueues a paste as a single transaction, with retry receipts that survive a lost answer. */
export async function saveNoteTransaction(resource: Resource, mutations: NoteMutation[]) {
  const covered = mutations.filter(({ id }) => coveredRecords.has(id));
  if (covered.length && !(await verifyHeldSaveAccount(lastRuntime?.namespace))) {
    toasts.error(noteSaveMessages.refused);
    throw new ReportedSaveError("Another account's record is shown");
  }
  covered.forEach(({ id }) => coveredRecords.delete(id));
  const atomicGroup = crypto.randomUUID();
  const saves = mutations.map((mutation) => hold(resource, mutation, atomicGroup));
  flushHeldSaves();
  return Promise.all(saves);
}

/** Flushes waiting edits immediately without resetting an active retry delay. */
export function flushHeldSaves() {
  if (isFailing()) return;
  requestSend();
}

/** The account whose records are read: the last one while its runtime is replaced, none in a public link. */
function resolveReadAccount() {
  return get(isPublicLinkOpen) ? undefined : lastRuntime?.namespace;
}

/** Lays the changes the server may not have yet over records read from it. */
export type HeldChanges = {
  apply<T extends { id: unknown }>(record: T): T;
  /** The blocks among `ids` whose creation is not saved yet. */
  unsavedBlocks(ids: string[]): Record<string, unknown>[];
};

/** Whether the browser is known to be signed in to this tab's account; no answer changes nothing else. */
async function isOwnAccountSignedIn() {
  try {
    const session = await (await authClient()).getSession();
    const userId = session.ok && session.data.session?.actorId;
    if (!userId) return false;
    isOtherSignedIn = `user:${userId.replace(/^user:/, "")}` !== lastRuntime?.namespace;
    return !isOtherSignedIn;
  } catch {
    return false;
  }
}

/** Requires a session confirmation before a copy can use a held edit. */
export async function verifyHeldSaveAccount(account: string | undefined) {
  return account !== undefined && await isOwnAccountSignedIn() &&
    account === resolveReadAccount();
}

/**
 * Flushes before reading and overlays edits that may be newer than the response, for their own account only.
 * A record with such edits is not returned before the server has said, or refused to say, who is signed in,
 * or before `answerLimitMs` is over. Callers can supply a fallback when the owner is unconfirmed.
 */
export async function readWithHeldChanges<T>(
  read: (held: HeldChanges) => Promise<T>,
  answerLimitMs?: number,
  options?: { onUnverifiedAccount: () => T; protectUnverifiedRecords?: boolean }
): Promise<T> {
  if (isHoldingSaves()) {
    flushHeldSaves();
    await settleWithin(untilSendSettles(), READ_WAIT_LIMIT_MS);
  }
  for (;;) {
    const [account, wasOtherSignedIn, edits] = [resolveReadAccount(), isOtherSignedIn, editCount];
    const { result, hasHeld, readIds } = await readOnce(read);
    if (!hasHeld && ![...readIds].some((id) => coveredRecords.has(id))) return result;
    const askedAt = Date.now();
    const answer = isOwnAccountSignedIn();
    const verified = await (answerLimitMs === undefined ? answer : settleWithin(answer, answerLimitMs));
    if (verified && account === resolveReadAccount()) {
      readIds.forEach((id) => coveredRecords.delete(id));
    } else if (options) {
      if (options.protectUnverifiedRecords)
        readIds.forEach((id) => coveredRecords.add(id));
      return options.onUnverifiedAccount();
    }
    const isLate = answerLimitMs === undefined && Date.now() - askedAt > READ_WAIT_LIMIT_MS;
    const isEdited = [...readIds].some((id) => (lastEdits.get(id) ?? 0) > edits);
    const isSame = isOtherSignedIn === wasOtherSignedIn && account === resolveReadAccount();
    if (isSame && !(isLate && isEdited)) return result;
  }
}

async function readOnce<T>(read: (held: HeldChanges) => Promise<T>) {
  let hasHeld = false;
  const readIds = new Set<string>();
  const confirmed: HeldSave[] = [];
  const account = resolveReadAccount();
  const isOwnRead = () => account !== undefined &&
    account === namespace && account === resolveReadAccount();
  const resolveChanges = () => {
    if (!isOwnRead()) return [];
    const changes: HeldSave[] = [];
    const refused = [...new Set(refusedEdits.values())].map((mutation) => ({
      mutation,
      waiters: [],
      isRetry: false
    }));
    [...refused, ...confirmed, ...inFlight, ...pending].forEach((save) => combine(changes, save));
    return changes.map((save) => save.mutation);
  };
  openReads.add(confirmed);
  try {
    const result = await read({
      apply(record) {
        readIds.add(String(record.id));
        if (account === undefined || account !== resolveReadAccount()) return record;
        const changes = resolveChanges().filter(({ id }) => id === String(record.id));
        rememberStored(record, new Set(changes.flatMap(fieldsOf)));
        hasHeld ||= changes.length > 0;
        if (isOtherSignedIn && changes.length > 0) coveredRecords.add(String(record.id));
        return isOtherSignedIn ? record : changes.reduce(applyChange, record);
      },
      unsavedBlocks(ids) {
        ids.forEach((id) => readIds.add(id));
        const blocks = resolveChanges().flatMap((change) =>
          change.operation === "insert" && ids.includes(change.id)
            ? [{ ...change.record }]
            : []
        );
        hasHeld ||= blocks.length > 0;
        return isOtherSignedIn ? [] : blocks;
      }
    });
    return { result, hasHeld, readIds };
  } finally {
    openReads.delete(confirmed);
  }
}

/** The latest value of a property that is not saved yet, if there is one. */
export function findHeldPropertyValue(recordId: string, propertyId: string) {
  if (isOtherSignedIn || coveredRecords.has(recordId)) return undefined;
  return unconfirmedEdits(recordId)
    .flatMap(({ relations }) => relations?.propertyValues ?? [])
    .filter((target) => target.$ref === propertyId)
    .at(-1);
}

function unconfirmedEdits(recordId: string) {
  if (!namespace || resolveReadAccount() !== namespace) return [];
  return [
    ...refusedEdits.values(),
    ...[...inFlight, ...pending].map(({ mutation }) => mutation)
  ].filter(({ id }) => id === recordId);
}

/** The fields and properties of a record whose latest edit the server has not confirmed. */
export function resolveUnconfirmedFields(recordId: string) {
  return new Set(unconfirmedEdits(recordId).flatMap(fieldsOf));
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

function fieldsOf({ operation, record, relations }: HeldMutation) {
  if (operation === "trash") return [operation];
  const targets = Object.values(relations ?? {}).flat();
  return [
    ...Object.keys(record ?? {}).filter((field) => field !== "id"),
    ...targets.map((target) => target.$ref)
  ];
}

/** The values of a change, by field or property. */
function valuesOf({ record, relations }: Partial<HeldMutation>) {
  const targets = Object.values(relations ?? {}).flat();
  return {
    ...record,
    ...Object.fromEntries(targets.map(({ $ref, value }) => [$ref, value]))
  } as Record<string, unknown>;
}

function storedValuesOf({ propertyValues, ...record }: Record<string, any>) {
  const targets = normalizePropertyRows(propertyValues).map(({ id, value }) => ({ $ref: id, value }));
  return valuesOf({ record, relations: { targets } });
}

/** The same text for equal values: the server reorders keys and may drop an empty value. */
function comparable(value: unknown) {
  if (value === undefined || value === null || String(value) === "") return "";
  return JSON.stringify(value, (_key, part) =>
    part && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort())
      : part
  );
}

function remember(id: unknown, values: Record<string, unknown>, isLost = false) {
  for (const [field, value] of Object.entries(values)) {
    const key = `${id}|${field}`;
    const earlier = isLost ? (knownValues.get(key) ?? [""]) : [];
    knownValues.set(key, [...new Set([...earlier, comparable(value)])]);
  }
}

/** Notes what later edits of a record are based on, leaving out fields with an unconfirmed edit. */
export function rememberStored(
  record: { id: unknown },
  edited = resolveUnconfirmedFields(String(record.id))
) {
  if (!resolveReadAccount()) return;
  const values = Object.entries(storedValuesOf(record));
  remember(record.id, Object.fromEntries(values.filter(([field]) => !edited.has(field))));
}

function keepRefused(mutation: HeldMutation) {
  const { record, relations, ...rest } = mutation;
  for (const field of fieldsOf(mutation)) {
    const isWhole = ["insert", "trash"].includes(mutation.operation);
    const edit =
      record && field in record
        ? { ...rest, record: { [field]: record[field] } }
        : { ...rest, relations: pickTargets(relations, field) };
    refusedEdits.set(`${mutation.id}|${field}`, isWhole ? mutation : edit);
  }
}

function pickTargets(relations: HeldMutation["relations"], ref: string) {
  return Object.fromEntries(
    Object.entries(relations ?? {}).map(([name, targets]) => [
      name,
      targets.filter((target) => target.$ref === ref)
    ])
  );
}

/** Clears the leave warning for discarded or confirmed fields of a record. */
export function forgetRefusedEdits(id: string, fields?: string[]) {
  [...refusedEdits.keys()].forEach((key) => {
    const isForgotten = fields
      ? fields.some((field) => key === `${id}|${field}`)
      : key.startsWith(`${id}|`);
    if (isForgotten) refusedEdits.delete(key);
  });
  publishState();
}

/** Discards a refused title when there is no newer save of that title underway. */
export function discardRefusedLabel(id: string, label: string) {
  if (namespace !== resolveReadAccount() || namespace === undefined ||
    refusedEdits.get(`${id}|label`)?.record?.label !== label ||
    [...pending, ...inFlight].some(({ mutation }) =>
      mutation.id === id && fieldsOf(mutation).includes("label")
    )) return false;
  forgetRefusedEdits(id, ["label"]);
  return true;
}

/** Whether the server refused any edits to these displayed records. */
export function hasRefusedEdits(ids: string[]) {
  const records = new Set(ids);
  return [...refusedEdits.values()].some(({ id }) => records.has(id));
}

/** Waits until no save to the displayed records is left, also those made meanwhile. */
export async function waitForHeldEdits(readIds: () => string[]) {
  for (;;) {
    const records = new Set(readIds());
    const saves = [...inFlight, ...pending].filter(({ mutation }) =>
      records.has(mutation.id)
    );
    if (saves.length === 0) return;
    await Promise.allSettled(
      saves.map(({ waiters }) => new Promise((resolve, reject) => waiters.push({ resolve, reject })))
    );
  }
}

function isFailing() {
  return failedAttempts > 0;
}

function hold(resource: Resource, input: NoteMutation, atomicGroup?: string): Promise<unknown> {
  install();
  namespace = lastRuntime?.namespace;
  const { debounceKey: _key, debounceMs, ...mutation } = input;
  if (coveredRecords.has(mutation.id)) {
    return verifyHeldSaveAccount(namespace).then((verified) => {
      if (verified) {
        coveredRecords.delete(mutation.id);
        return hold(resource, input, atomicGroup);
      }
      toasts.error(noteSaveMessages.refused);
      throw new ReportedSaveError("Another account's record is shown");
    });
  }
  if (mutation.operation === "trash") forgetRefusedEdits(mutation.id);
  lastEdits.set(mutation.id, ++editCount);
  return new Promise<unknown>((resolve, reject) => {
    if (pending.length === 0) heldSince = Date.now();
    const isChanged = combine(pending, {
      mutation: { ...mutation, resource },
      waiters: [{ resolve, reject }],
      isRetry: false,
      atomicGroup,
      mutationId: atomicGroup && crypto.randomUUID()
    });
    publishState();
    if (atomicGroup) return;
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

/** Folds newer values into the last compatible save and reports any change. */
function combine(list: HeldSave[], next: HeldSave) {
  if (next.atomicGroup) {
    list.push(next);
    return true;
  }
  for (let index = list.length - 1; index >= 0; index--) {
    const older = list[index];
    if (
      older.mutation.id !== next.mutation.id ||
      older.mutation.resource !== next.mutation.resource
    ) {
      continue;
    }
    if (older.atomicGroup) break;
    const mutation = foldMutations(older.mutation, next.mutation);
    if (mutation) {
      const isChanged = !compareObjects(older.mutation, mutation);
      list[index] = {
        mutation,
        waiters: [...older.waiters, ...next.waiters],
        isRetry: older.isRetry || next.isRetry,
        isReplayed: older.isReplayed || next.isReplayed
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

/** Puts the edits that wait directly before a paste into its transaction while a closing page can still send both. */
function joinEditsToPaste(saves: HeldSave[]) {
  const start = saves.findIndex((save) => save.atomicGroup);
  if (start < 1 || saves.slice(0, start).some(({ mutationId }) => mutationId)) return saves;
  const { atomicGroup } = saves[start];
  const isAfter = (save: HeldSave, index: number) => index > start && save.atomicGroup !== atomicGroup;
  const end = saves.findIndex(isAfter);
  const rest = end < 0 ? [] : saves.slice(end);
  const joined = saves.slice(0, saves.length - rest.length).map((save) =>
    save.atomicGroup ? save : { ...save, atomicGroup, mutationId: crypto.randomUUID() });
  const bytes = new TextEncoder().encode(JSON.stringify(transactionOf(joined))).byteLength;
  const fits = joined.length <= MAX_CHANGES_PER_REQUEST && bytes <= KEEPALIVE_LIMIT_BYTES;
  return fits ? [...joined, ...rest] : saves;
}

/** Sends one batch at a time and settles it only for the account that owns it. */
async function sendPending() {
  clearTimeout(timer);
  isFlushRequested = false;
  isComparing ||= isOtherSignedIn;
  if (pending.length === 0) return;
  if (!isAccountOpen(namespace)) return;
  if (!isComparing) pending = joinEditsToPaste(pending);
  const limit = isComparing ? MAX_RECORDS_PER_READ : MAX_CHANGES_PER_REQUEST;
  const group = pending[0].atomicGroup;
  const boundary = pending.findIndex((save) => save.atomicGroup !== group);
  const groupEnd = boundary < 0 ? pending.length : boundary;
  let batch = pending.slice(0, group ? groupEnd : Math.min(groupEnd, limit));
  const sentNamespace = namespace;
  inFlight = batch;
  pending = pending.slice(batch.length);
  isFlushRequested = pending.length > 0;
  let outcomes: SaveOutcome[] | undefined;
  if (isComparing) {
    try {
      const stored = await readStored(batch);
      if (!(await isOwnAccountSignedIn())) throw new Error("The account is not known to be signed in");
      if (inFlight !== batch) return;
      const isDeletion = ({ mutation }: HeldSave) => mutation.operation === "trash";
      batch = batch.filter((save) => !isDeletion(save) || !isChangedElsewhere(save, stored));
      inFlight = batch = batch.filter((save) => isDeletion(save) || !isChangedElsewhere(save, stored));
    } catch (refusal) {
      const error = isRateLimitError(refusal) ? refusal : undefined;
      outcomes = batch.map(() => ({ ok: false, error }));
    }
  }
  outcomes ??= batch.length > 0 ? await sendBatch(batch, sentNamespace) : [];
  if (namespace !== sentNamespace || inFlight !== batch) return;
  inFlight = [];
  settleBatch(batch, outcomes);
}

async function readStored(batch: HeldSave[]): Promise<Map<string, { id: unknown }>> {
  if (batch.length > MAX_RECORDS_PER_READ) {
    const chunks = [];
    for (let start = 0; start < batch.length; start += MAX_RECORDS_PER_READ)
      chunks.push(await readStored(batch.slice(start, start + MAX_RECORDS_PER_READ)));
    return new Map(chunks.flatMap((chunk) => [...chunk]));
  }
  const ids = batch.map(({ mutation }) => mutation.id);
  const resources = new Set(batch.map(({ mutation }) => mutation.resource));
  const results = (await datafn.query(
    [...resources].map((resource) => ({
      resource,
      select: ["*", "propertyValues.*#"],
      filters: { id: { $in: ids } },
      limit: MAX_RECORDS_PER_READ,
      metadata: { includeTrashed: true, includeArchived: true, includeAncestorInactive: true }
    })) as never
  )) as unknown as { data: { id: unknown }[] }[];
  return new Map(results.flatMap(({ data }) => data).map((record) => [String(record.id), record]));
}

/** Leaves a stored value that changed since the edit as it is, and keeps the edit in sight as unsaved. */
function isChangedElsewhere({ mutation, waiters }: HeldSave, stored: Map<string, object>) {
  const record = stored.get(mutation.id);
  if (!record) return false;
  const [held, current] = [valuesOf(mutation), storedValuesOf(record)];
  const isWhole = ["insert", "trash"].includes(mutation.operation);
  const fields = isWhole ? ["body", "label", "notes", "text"] : fieldsOf(mutation);
  const isChanged = isKeptBlockTakenOut(held, current) || fields.some((field) => {
    if (UNCOMPARED_FIELDS.has(field)) return false;
    const known = knownValues.get(`${mutation.id}|${field}`) ?? [""];
    return ![...known, comparable(held[field])].includes(comparable(current[field]));
  });
  if (!isChanged) return false;
  keepRefused(mutation);
  toasts.error(noteSaveMessages.refused);
  const error = new ChangedElsewhereError("The value changed elsewhere");
  waiters.forEach((waiter) => waiter.reject(error));
  return true;
}

/** Whether a new order drops a block whose deletion was held back, which nobody could reach then. */
function isKeptBlockTakenOut(held: Record<string, unknown>, current: Record<string, unknown>) {
  const [next, stored] = [held.mdChildOrder, current.mdChildOrder];
  if (!Array.isArray(next) || !Array.isArray(stored)) return false;
  return stored.some((id) => !next.includes(id) && refusedEdits.has(`${id}|trash`));
}

/** Takes the fields a later change has stored out of an earlier one of the same record that is sent again. */
function dropOverwritten(save: HeldSave, { mutation: stored }: HeldSave): HeldSave[] {
  const fields = Object.entries(save.mutation.record ?? {});
  const kept = fields.filter(([field]) => field === "id" || !(field in (stored.record ?? {})));
  if (save.mutation.id !== stored.id || kept.length === fields.length) return [save];
  const mutation = { ...save.mutation, record: Object.fromEntries(kept) };
  if (fieldsOf(mutation).length > 0) return [{ ...save, mutation, mutationId: crypto.randomUUID() }];
  save.waiters.forEach((waiter) => waiter.resolve(undefined));
  return [];
}

function settleBatch(batch: HeldSave[], outcomes: SaveOutcome[]) {
  let unsaved: HeldSave[] = [];
  let retryError: unknown;
  let shouldRetry = false;
  let isAnyRefused = false;
  let isSeparated = false;
  batch.forEach((save, index) => {
    const outcome = outcomes[index];
    if (outcome.ok || isAlreadyDeleted(save, outcome.error)) {
      openReads.forEach((confirmed) => combine(confirmed, save));
      forgetRefusedEdits(save.mutation.id, fieldsOf(save.mutation));
      remember(save.mutation.id, valuesOf(save.mutation));
      save.waiters.forEach((waiter) => waiter.resolve(undefined));
      unsaved = unsaved.flatMap((earlier) => dropOverwritten(earlier, save));
      return;
    }
    if (outcome.isReplay) {
      isComparing = isFlushRequested = true;
      unsaved.push({ ...save, isRetry: true, isReplayed: true });
      return;
    }
    const isUnknown = !isPermanentError(outcome.error) && !isTransientError(outcome.error);
    if (save.atomicGroup && (isPermanentError(outcome.error) || (isUnknown && isFailing()))) {
      isSeparated = true;
      unsaved.push({ ...save, atomicGroup: undefined });
      return;
    }
    if (isAlreadyInserted(save, outcome.error)) {
      unsaved.push({
        ...save,
        mutationId: undefined,
        mutation: { ...save.mutation, operation: "merge" }
      });
      return;
    }
    if (isPermanentError(outcome.error)) {
      isAnyRefused = true;
      keepRefused(save.mutation);
      logger.error({ at: "heldNoteSaves.refused", error: outcome.error });
      const reported = new RefusedSaveError("The change was refused");
      save.waiters.forEach((waiter) => waiter.reject(reported));
      return;
    }
    retryError = outcome.error;
    shouldRetry = true;
    isComparing ||= !isRateLimitError(outcome.error);
    unsaved.push({ ...save, isRetry: true, isReplayed: false });
  });
  if (isAnyRefused) toasts.error(noteSaveMessages.refused);
  if (unsaved.length > 0) {
    const newer = pending;
    pending = unsaved;
    newer.forEach((save) => combine(pending, save));
  }
  if (pending.length === 0 && isAccountOpen(namespace)) isComparing = false;
  if (shouldRetry && unsaved.length > 0) {
    failedAttempts += 1;
    schedule(resolveRetryDelay(retryError, failedAttempts));
  } else {
    if (!isSeparated) failedAttempts = 0;
    if (unsaved.length > 0 || isFlushRequested) requestSend();
    else if (pending.length > 0) scheduleHeldSend();
  }
  publishState();
}

/** A retried insert may already have succeeded before its answer was lost. */
function isAlreadyInserted(save: HeldSave, error: unknown) {
  const { code, path } = (error ?? {}) as { code?: unknown; path?: unknown };
  return (
    save.isRetry &&
    save.mutation.operation === "insert" &&
    code === "CONFLICT" &&
    path === "id"
  );
}

/** A block another device deleted first is as gone as this deletion wants it. */
function isAlreadyDeleted(save: HeldSave, error: unknown) {
  return (
    !save.atomicGroup &&
    save.mutation.operation === "trash" &&
    (error as { code?: unknown } | null | undefined)?.code === "NOT_FOUND"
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

/** Signing out leaves the account's context before its runtime is gone; a save tried then can only fail. */
function isAccountOpen(expected: string | undefined) {
  return get(datafnRuntime)?.namespace === expected && datafn.currentNamespace() === expected;
}

/** A valid session after a generic refusal may have been restored in another tab. */
async function classifySessionRefusal(error: unknown) {
  const { code, message } = (error ?? {}) as Partial<Error> & { code?: string };
  if (code !== "FORBIDDEN") return;
  if (message === "Authenticated session is required") return "wait";
  if (message !== "Authorization denied") return;
  return (await isOwnAccountSignedIn()) ? "replay" : "wait";
}

/** Splits permanent refusals immediately and unknown refusals after one retry. */
async function sendBatch(
  batch: HeldSave[],
  account: string | undefined
): Promise<SaveOutcome[]> {
  let error: unknown;
  if (account !== undefined && isAccountOpen(account)) {
    try {
      const result = await mutate(batch);
      return batch.map((_, index) =>
        resolveOutcome(Array.isArray(result) ? result[index] : result)
      );
    } catch (refusal) {
      const session = await classifySessionRefusal(refusal);
      if (!session && !isRateLimitError(refusal) && account === lastRuntime?.namespace)
        batch.forEach(({ mutation }) => remember(mutation.id, valuesOf(mutation), true));
      if (session === "replay" && !batch.some(({ isReplayed }) => isReplayed))
        return batch.map(() => ({ ok: false, error: undefined, isReplay: true }));
      error = session === "wait" ? undefined : refusal;
    }
  }
  const isSplit =
    batch.length > 1 &&
    !batch[0].atomicGroup &&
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

function changesOf(batch: HeldSave[]) {
  return batch.map(({ mutation, mutationId }) => ({
    ...mutation,
    version: tableOf(mutation.resource).version,
    ...(mutationId && { clientId: "nucleum-held-note", mutationId })
  }));
}

function transactionOf(batch: HeldSave[]) {
  return { atomic: true, steps: changesOf(batch).map((mutation) => ({ mutation })) };
}

/**
 * Has the open lists read again after a transaction, which DataFn does not announce as a change. The cursor lies
 * after every change, so nothing is returned; a local copy would keep that cursor and must never see it.
 */
function refreshOpenLists(batch: HeldSave[]) {
  if (!isSavingNotesDirectly() || !isAccountOpen(namespace)) return;
  const cursors = Object.fromEntries(batch.map(({ mutation }) => [mutation.resource, LAST_CURSOR]));
  void datafn.sync.pull({ clientId: "nucleum-held-note", cursors, limit: 1 })
    .catch((error) => logger.error({ at: "heldNoteSaves.refreshOpenLists", error }));
}

/** Keeps a paste together on the wire, including successful steps replayed after a lost answer. */
async function mutate(batch: HeldSave[]) {
  if (!batch[0].atomicGroup) return datafn.mutate(changesOf(batch));
  const result = await datafn.transact(transactionOf(batch)) as { ok: boolean; results?: { ok: boolean; rolledBack?: boolean }[] } | null;
  if (typeof result?.ok !== "boolean") {
    throw Object.assign(new Error("The answer does not say whether the paste is stored"), { code: "UNKNOWN_OUTCOME" });
  }
  if (result.ok) refreshOpenLists(batch);
  return result.results?.find((step) => !step.ok && !step.rolledBack) ?? result;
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
      : refusedEdits.size > 0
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

/** Tries once more even between retries, since a sign-out drops what is left. */
async function sendBeforeRuntimeCloses() {
  requestSend();
  await untilSendSettles();
}

/** Drops what belongs to an account that is no longer open. */
function discard() {
  const dropped = [...inFlight, ...pending];
  pending = [];
  inFlight = [];
  refusedEdits.clear();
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
  const isWaiting = pending.length + inFlight.length > 0;
  isComparing = !runtime || (isWaiting && runtime.namespace === namespace);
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
