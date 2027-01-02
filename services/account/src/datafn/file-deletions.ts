import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
  datafnCommitEventsPlugin,
  drainCommitEvents,
  ensureCommitEventTables,
  takeCommitEventFence,
  type DataFnAction,
  type DatafnCommitEvent,
  type DatafnCommitEventsPlugin,
  type DrainCommitEventsResult
} from '@datafn/server';
import { FileFnError, type FileFn, type FileFnRuntime } from '@filefn/server';
import {
  NotFoundError,
  wrapWithRowLevelNamespace,
  type Adapter,
  type CreateParams,
  type TransactionAdapter,
  type WhereClause
} from '@superfunctions/db';
import { resolveAccountUserNamespace } from './namespace.js';

/** Model of the pending FileFn deletion table in the regional sync database. */
export const FILE_DELETIONS_MODEL = 'accountFileDeletions';

/** Type of the DataFn commit event owed for a permanently deleted `file` record. */
export const FILE_DELETION_EVENT_TYPE = 'file.record-deleted';

const FILE_RESOURCE = 'file';
const RECEIPTS_TABLE = '__datafn_idempotency';
const KEPT_FILES_KEY = 'nucleum-replaced-files';
const COMMIT_EVENTS_TABLE = '__datafn_commit_events';
const COUNT_PAGE_SIZE = 1000;
const CAPTURE_LEASE_MS = 10 * 60 * 1000;
const RETRY_BASE_MS = 60 * 1000;
const RETRY_MAX_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETRY_LIMIT = 100;
const SWEEP_INTERVAL_MS = 60 * 1000;
const SWEEP_LIMIT = 20;
const RECORD_WRITE_OPERATIONS = new Set(['insert', 'merge', 'replace']);
const RERUN_ERROR_CODES = new Set(['INTERNAL', 'MUTATION_FAILED', 'FORBIDDEN', 'NOT_FOUND']);
const MAX_ERROR_LENGTH = 500;

/** One pending FileFn deletion owned by `principalId`. */
export interface PendingFileDeletion {
  id: string;
  principalId: string;
  fileId: string;
  /** The deleted `file` record; the deletion is owed only while it stays gone. */
  recordId: string;
  attempts: number;
}

/** What happened to one pending deletion. */
export type FileDeletionOutcome = 'deleted' | 'kept' | 'retrying';

/**
 * One mutation of a DataFn write payload: its position in the list DataFn
 * answers per mutation (push mutations, mutation batch, transact steps) and
 * the identifiers its result carries.
 */
export interface FileRecordWrite {
  slot: number;
  recordId: string;
  mutationId?: string;
}

/** A `file` record a write permanently deletes, with the FileFn ids it may reference. */
export interface FileRecordDeletion {
  recordId: string;
  /** The `delete` mutation. */
  write: FileRecordWrite;
  /**
   * FileFn ids that earlier `insert`, `merge` or `replace` mutations in the
   * same request set on the record, in request order, with the mutation that
   * set each. The stored value is read separately.
   */
  fileIds: { fileId: string; write: FileRecordWrite }[];
}

/** A FileFn id set and deleted within one request, owed only if DataFn applied both writes. */
interface RequestFileDeletion {
  fileId: string;
  recordId: string;
  writes: FileRecordWrite[];
}

/** Deletions one DataFn write may owe, captured before DataFn runs it. */
export interface CapturedFileDeletions {
  action: DataFnAction;
  payload: unknown;
  principalId: string;
  /** Rows for the stored `fileId` of each deleted record, written before DataFn ran. */
  stored: PendingFileDeletion[];
  /** File ids the request itself set on a record it then deleted. */
  requested: RequestFileDeletion[];
}

/** Totals from one cleanup run. */
export interface FileDeletionRetryResult {
  deleted: number;
  kept: number;
  retrying: number;
}

/** Dependencies of the `file` record deletion cascade. */
export interface CreateFileDeletionCascadeInput {
  /** Unscoped regional sync database holding the `file` records. */
  database: Adapter;
  /** Returns the region's FileFn, or null when file storage is not configured. */
  getFileFn: () => Promise<FileFn | null>;
  /** Drains commit events when the commit producer is enabled. */
  drainEvents?: (limit: number) => Promise<DrainCommitEventsResult>;
  /** Host hook that keeps deferred work alive after the response. */
  runtime?: FileFnRuntime;
  /** Receives deletion failures; it must not throw. */
  onError?: (error: unknown, context: { attempts: number }) => void;
  /** Clock override for tests. */
  now?: () => number;
  /**
   * Shared throttle for {@link FileDeletionCascade.sweep}. Defaults to one
   * per process or Worker isolate, since the Worker builds a cascade per
   * request.
   */
  sweepThrottle?: { lastSweepAt: number };
}

const processSweepThrottle = { lastSweepAt: Number.NEGATIVE_INFINITY };

/**
 * Deletes the FileFn file behind a `file` record once that record is
 * permanently deleted through DataFn. Trashing is a merge and never cascades.
 * A file is deleted only when a record DataFn applied in the principal's
 * namespace referenced it, DataFn applied that record's deletion, no other
 * record in the namespace references it and FileFn reports the principal as
 * its owner. The caller passes only sessions that `/files` would accept.
 */
export interface FileDeletionCascade {
  /**
   * Reads what a `push`, `mutation` or `transact` payload may orphan by
   * permanently deleting `file` records, before DataFn runs it. Each deleted
   * record's stored `fileId` gets a pending row, leased for ten minutes so
   * the cleanup run leaves it to the request; a `fileId` an earlier mutation
   * in the same request set on the record is held in memory until DataFn
   * answers. Null when nothing is deleted. A storage failure rejects so the
   * write is refused and retried by the client instead of orphaning the file.
   */
  capture(
    action: DataFnAction,
    payload: unknown,
    principalId: string
  ): Promise<CapturedFileDeletions | null>;
  /**
   * Settles captured deletions with the DataFn response body. A request-set
   * `fileId` counts only when the body reports both the write that set it and
   * the delete as applied; its pending row is written before this resolves,
   * so every owed deletion is durable before any FileFn call starts. The
   * FileFn and storage work then runs in the background and never holds the
   * response; each deletion is settled as described on the interface, and a
   * failure or cut-off leaves the row for the cleanup run with exponential
   * backoff. Never rejects, so the write response is unaffected.
   */
  settle(captured: CapturedFileDeletions, responseBody: unknown): Promise<void>;
  /**
   * Settles up to `limit` pending deletions whose lease or backoff has
   * elapsed, oldest first. Each row is claimed with a fresh lease before it
   * is settled, so concurrent runs never settle the same row twice.
   */
  retryDue(options?: { limit?: number }): Promise<FileDeletionRetryResult>;
  /**
   * Retries due deletions in the background at most once a minute per
   * process or Worker isolate. The DataFn server calls it after each
   * authenticated request, so failed or interrupted deletions are retried in
   * every runtime without a scheduler. Never throws.
   */
  sweep(): void;
}

/** Creates the `file` record deletion cascade over the regional sync database. */
export function createFileDeletionCascade(
  input: CreateFileDeletionCascadeInput
): FileDeletionCascade {
  const now = input.now ?? Date.now;
  const sweepThrottle = input.sweepThrottle ?? processSweepThrottle;
  const records = scopeFileRecords(input.database);
  const table = input.database;

  const report = (error: unknown, attempts: number): void => {
    try {
      input.onError?.(error, { attempts });
    } catch {
      return;
    }
  };

  const settleOne = async (
    pending: PendingFileDeletion
  ): Promise<FileDeletionOutcome> => {
    const byId: WhereClause[] = [{ field: 'id', operator: 'eq', value: pending.id }];
    try {
      const namespace = resolveAccountUserNamespace(pending.principalId);
      if (
        (await findFileRecord(records, namespace, pending.recordId)) ||
        (await hasFileReference(records, namespace, pending.fileId))
      ) {
        await table.delete({ model: FILE_DELETIONS_MODEL, where: byId });
        return 'kept';
      }
      const fileFn = await input.getFileFn();
      if (!fileFn) {
        throw new Error('FileFn is not configured for this region');
      }
      const outcome = await deleteOwnedFile(fileFn, pending);
      await table.delete({ model: FILE_DELETIONS_MODEL, where: byId });
      return outcome;
    } catch (error) {
      const attempts = pending.attempts + 1;
      report(error, attempts);
      try {
        await table.update({
          model: FILE_DELETIONS_MODEL,
          where: byId,
          data: {
            attempts,
            nextAttemptAt: now() + retryDelayMs(attempts),
            lastError: describeError(error)
          }
        });
      } catch (updateError) {
        report(updateError, attempts);
      }
      return 'retrying';
    }
  };

  const record = async (
    principalId: string,
    fileId: string,
    recordId: string
  ): Promise<PendingFileDeletion> => {
    const entry: PendingFileDeletion = {
      id: randomUUID(),
      principalId,
      fileId,
      recordId,
      attempts: 0
    };
    const createdAt = now();
    await table.create({
      model: FILE_DELETIONS_MODEL,
      data: {
        id: entry.id,
        principalId,
        fileId,
        recordId,
        attempts: 0,
        nextAttemptAt: createdAt + CAPTURE_LEASE_MS,
        lastError: null,
        createdAt
      }
    });
    return entry;
  };

  /**
   * Writes a pending row for each request-set `fileId` the response reports
   * applied, so every owed deletion is durable before any FileFn or storage
   * call starts. A row that cannot be written is reported; DataFn has
   * already applied the write.
   */
  const recordApplied = async (
    captured: CapturedFileDeletions,
    responseBody: unknown
  ): Promise<PendingFileDeletion[]> => {
    if (captured.requested.length === 0) return [];
    const applied = appliedWrites(captured.action, captured.payload, responseBody);
    const owed: PendingFileDeletion[] = [];
    for (const candidate of captured.requested) {
      if (!candidate.writes.every(applied)) continue;
      try {
        owed.push(await record(captured.principalId, candidate.fileId, candidate.recordId));
      } catch (error) {
        report(error, 0);
      }
    }
    return owed;
  };

  /**
   * Runs FileFn work past the response: through the host's `defer` hook when
   * it has one (Worker `waitUntil`), otherwise detached, as on Node. Work cut
   * off midway leaves its leased rows for {@link FileDeletionCascade.sweep}.
   */
  const runInBackground = (work: Promise<unknown>): void => {
    const settled = work.then(
      () => undefined,
      (error: unknown) => report(error, 0)
    );
    input.runtime?.defer?.(settled);
  };

  /**
   * Moves a due row's lease forward in one conditional update; false when
   * another run claimed or settled it first. `update` is used rather than
   * `updateMany` because the postgres-js driver reports no affected-row count.
   */
  const claim = async (row: Record<string, unknown>): Promise<boolean> => {
    try {
      await table.update({
        model: FILE_DELETIONS_MODEL,
        where: [
          { field: 'id', operator: 'eq', value: row.id },
          { field: 'nextAttemptAt', operator: 'eq', value: row.nextAttemptAt }
        ],
        data: { nextAttemptAt: now() + CAPTURE_LEASE_MS }
      });
      return true;
    } catch (error) {
      if (error instanceof NotFoundError) return false;
      throw error;
    }
  };

  const retryDue = async (
    options: { limit?: number } = {}
  ): Promise<FileDeletionRetryResult> => {
    const rows = await table.findMany<Record<string, unknown>>({
      model: FILE_DELETIONS_MODEL,
      where: [{ field: 'nextAttemptAt', operator: 'lte', value: now() }],
      orderBy: [{ field: 'nextAttemptAt', direction: 'asc' }],
      limit: options.limit ?? DEFAULT_RETRY_LIMIT
    });
    const result: FileDeletionRetryResult = { deleted: 0, kept: 0, retrying: 0 };
    for (const row of rows) {
      if (!(await claim(row))) continue;
      const outcome = await settleOne({
        id: String(row.id),
        principalId: String(row.principalId),
        fileId: String(row.fileId),
        recordId: String(row.recordId),
        attempts: Number(row.attempts ?? 0)
      });
      result[outcome] += 1;
    }
    return result;
  };

  return {
    async capture(action, payload, principalId) {
      const deletions = fileRecordDeletions(action, payload);
      if (deletions.length === 0) return null;
      const namespace = resolveAccountUserNamespace(principalId);
      const captured: CapturedFileDeletions = {
        action,
        payload,
        principalId,
        stored: [],
        requested: []
      };
      const seen = new Set<string>();
      for (const deletion of deletions) {
        const storedFileId = (await findFileRecord(records, namespace, deletion.recordId))?.fileId;
        if (
          typeof storedFileId === 'string' &&
          storedFileId.length > 0 &&
          !seen.has(storedFileId)
        ) {
          seen.add(storedFileId);
          captured.stored.push(await record(principalId, storedFileId, deletion.recordId));
        }
      }
      const requested = new Set<string>();
      for (const deletion of deletions) {
        for (const { fileId, write } of deletion.fileIds) {
          const key = JSON.stringify([deletion.recordId, fileId, write.slot, deletion.write.slot]);
          if (seen.has(fileId) || requested.has(key)) continue;
          requested.add(key);
          captured.requested.push({
            fileId,
            recordId: deletion.recordId,
            writes: [write, deletion.write]
          });
        }
      }
      return captured;
    },
    async settle(captured, responseBody) {
      const owed = [...captured.stored, ...(await recordApplied(captured, responseBody))];
      if (owed.length === 0) return;
      runInBackground((async () => {
        for (const entry of owed) {
          await settleOne(entry);
        }
      })());
    },
    retryDue,
    sweep() {
      const startedAt = now();
      const sinceLast = startedAt - sweepThrottle.lastSweepAt;
      if (sinceLast >= 0 && sinceLast < SWEEP_INTERVAL_MS) return;
      sweepThrottle.lastSweepAt = startedAt;
      runInBackground(retryDue({ limit: SWEEP_LIMIT }));
      if (input.drainEvents) runInBackground(input.drainEvents(SWEEP_LIMIT));
    }
  };
}

type FileRecordReads = Pick<Adapter, 'findOne' | 'findMany'>;

/** Applies the DataFn namespace rules to reads on a database or transaction. */
function scopeFileRecords(database: Adapter | TransactionAdapter): FileRecordReads {
  return wrapWithRowLevelNamespace(database as unknown as Adapter, {
    enabled: true,
    columnName: '__ns',
    mandatory: true
  });
}

function findFileRecord(records: FileRecordReads, namespace: string, recordId: string) {
  return records.findOne<Record<string, unknown>>({
    model: FILE_RESOURCE,
    where: [{ field: 'id', operator: 'eq', value: recordId }],
    namespace
  });
}

/** Whether any `file` record in the namespace points at the FileFn file. */
async function hasFileReference(
  records: FileRecordReads,
  namespace: string,
  fileId: string
): Promise<boolean> {
  const referencing = await records.findMany({
    model: FILE_RESOURCE,
    where: [{ field: 'fileId', operator: 'eq', value: fileId }],
    namespace,
    limit: 1
  });
  return referencing.length > 0;
}

/**
 * Deletes the file only when FileFn reports the principal as its owner. A
 * grant, even one allowing delete, is not enough: the owner's own records may
 * still reference the file. A file that is already gone counts as deleted; a
 * file the principal cannot read or does not own is left in place and counts
 * as kept, which is final.
 */
export async function deleteOwnedFile(
  fileFn: FileFn,
  pending: Pick<PendingFileDeletion, 'principalId' | 'fileId'>
): Promise<'deleted' | 'kept'> {
  const actor = { principalId: pending.principalId };
  try {
    const file = await fileFn.services.files.getFile(pending.fileId, actor);
    if (file.ownerId !== pending.principalId) return 'kept';
    await fileFn.services.files.deleteFile(pending.fileId, actor);
    return 'deleted';
  } catch (error) {
    if (error instanceof FileFnError && error.status === 404) return 'deleted';
    if (error instanceof FileFnError && error.status === 403) return 'kept';
    throw error;
  }
}

/**
 * Lists the `file` records a DataFn write payload permanently deletes, in
 * request order, mirroring how DataFn reads `push`, `mutation` (single or
 * batch) and `transact` (wrapped or bare mutation steps). `trash` is not a
 * deletion. Malformed entries are skipped; DataFn rejects them itself.
 */
export function fileRecordDeletions(
  action: DataFnAction,
  payload: unknown
): FileRecordDeletion[] {
  const setFileIds = new Map<string, { fileId: string; write: FileRecordWrite }[]>();
  const deletions: FileRecordDeletion[] = [];
  for (const { mutation, write } of fileRecordWrites(action, payload)) {
    const { recordId } = write;
    if (mutation.operation === 'delete') {
      deletions.push({ recordId, write, fileIds: [...(setFileIds.get(recordId) ?? [])] });
      continue;
    }
    const fileId = isRecord(mutation.record) ? mutation.record.fileId : undefined;
    if (
      typeof mutation.operation === 'string' &&
      RECORD_WRITE_OPERATIONS.has(mutation.operation) &&
      typeof fileId === 'string' &&
      fileId.length > 0
    ) {
      setFileIds.set(recordId, [...(setFileIds.get(recordId) ?? []), { fileId, write }]);
    }
  }
  return deletions;
}

/** The mutations of a DataFn write payload that name a `file` record, in request order. */
function* fileRecordWrites(
  action: DataFnAction,
  payload: unknown
): Generator<{ mutation: Record<string, unknown>; write: FileRecordWrite }> {
  for (const { slot, mutation } of writeMutations(action, payload)) {
    if (
      !isRecord(mutation) ||
      mutation.resource !== FILE_RESOURCE ||
      typeof mutation.id !== 'string' ||
      mutation.id.length === 0
    ) {
      continue;
    }
    const write: FileRecordWrite = {
      slot,
      recordId: mutation.id,
      ...(typeof mutation.mutationId === 'string' && mutation.mutationId.length > 0
        ? { mutationId: mutation.mutationId }
        : {})
    };
    yield { mutation, write };
  }
}

/**
 * Reads which payload mutations DataFn reports as applied. `push` answers a
 * list of applied mutation ids, also on a 400 after a partial batch, so a
 * mutation counts only when its id is unique in the payload. `mutation` and
 * `transact` answer one result per mutation or step; it counts only when it
 * is `ok` and names the record. Anything else counts as not applied.
 */
function appliedWrites(
  action: DataFnAction,
  payload: unknown,
  body: unknown
): (write: FileRecordWrite) => boolean {
  if (!isRecord(body)) return () => false;
  if (action === 'push') {
    const applied = isRecord(body.result) && Array.isArray(body.result.applied)
      ? new Set(body.result.applied)
      : new Set();
    const counts = new Map<string, number>();
    for (const { mutation } of writeMutations(action, payload)) {
      const mutationId = isRecord(mutation) ? mutation.mutationId : undefined;
      if (typeof mutationId === 'string') {
        counts.set(mutationId, (counts.get(mutationId) ?? 0) + 1);
      }
    }
    return (write) =>
      write.mutationId !== undefined &&
      counts.get(write.mutationId) === 1 &&
      applied.has(write.mutationId);
  }
  if (body.ok !== true) return () => false;
  let results: unknown[] = [];
  if (action === 'mutation') {
    results = Array.isArray(payload)
      ? (Array.isArray(body.result) ? body.result : [])
      : [body.result];
  } else if (action === 'transact' && isRecord(body.result) && Array.isArray(body.result.results)) {
    results = body.result.results;
  }
  return (write) => {
    const result = results[write.slot];
    return (
      isRecord(result) &&
      result.ok === true &&
      Array.isArray(result.affectedIds) &&
      result.affectedIds.includes(write.recordId) &&
      (write.mutationId === undefined || result.mutationId === write.mutationId)
    );
  };
}

/**
 * Reads which payload mutations DataFn refused for good: it answers a repeat
 * of such a mutation with the same refusal instead of running it again. A
 * request refused as a whole refuses none of them, apart from a single
 * mutation, whose conflict DataFn answers as the error of the request. A
 * transact that rolled back refuses none either: the refusal of the step that
 * failed was rolled back with it.
 */
function refusedWrites(
  action: DataFnAction,
  payload: unknown,
  body: unknown
): (write: FileRecordWrite) => boolean {
  if (!isRecord(body)) return () => false;
  const result = isRecord(body.result) ? body.result : {};
  if (action === 'push') {
    const refused = new Map<unknown, boolean>();
    for (const error of Array.isArray(result.errors) ? result.errors as unknown[] : []) {
      if (!isRecord(error)) continue;
      refused.set(error.mutationId, isFinalError(error) && refused.get(error.mutationId) !== false);
    }
    return (write) => refused.get(write.mutationId) === true;
  }
  if (action === 'mutation' && !Array.isArray(payload) && isRecord(body.error)) {
    const { code, details } = body.error;
    const refused = (code === 'CONFLICT' || code === 'RELATION_RESTRICTED') &&
      isFinalError({ ...(isRecord(details) && details), code });
    return () => refused;
  }
  if (isRecord(result.error) && result.error.code === 'TRANSACTION_ROLLED_BACK') return () => false;
  let results: unknown = result.results;
  if (action === 'mutation') results = Array.isArray(payload) ? body.result : [body.result];
  return (write) => {
    const answer: unknown = Array.isArray(results) ? results[write.slot] : undefined;
    return isRecord(answer) && answer.ok === false && Array.isArray(answer.errors) &&
      answer.errors.length > 0 && answer.errors.every(isFinalError);
  };
}

/** Mirrors which stored failures DataFn replays; it runs a mutation with any other failure again. */
function isFinalError(error: unknown): boolean {
  return isRecord(error) && error.retryable !== true &&
    !RERUN_ERROR_CODES.has(String(error.code)) &&
    !(error.code === 'CONFLICT' && error.path === 'id');
}

/** Lists the mutations of a DataFn write payload with their place in it; transact steps may be wrapped or bare. */
export function writeMutations(
  action: DataFnAction,
  payload: unknown
): { slot: number; mutation: unknown }[] {
  const indexed = (list: unknown[]) => list.map((mutation, slot) => ({ slot, mutation }));
  if (action === 'push') {
    return isRecord(payload) && Array.isArray(payload.mutations) ? indexed(payload.mutations) : [];
  }
  if (action === 'mutation') {
    return indexed(Array.isArray(payload) ? payload : [payload]);
  }
  if (action !== 'transact' || !isRecord(payload) || !Array.isArray(payload.steps)) {
    return [];
  }
  const mutations: { slot: number; mutation: unknown }[] = [];
  payload.steps.forEach((step: unknown, slot: number) => {
    if (!isRecord(step) || step.query) return;
    if (step.mutation) mutations.push({ slot, mutation: step.mutation });
    else if (typeof step.operation === 'string') mutations.push({ slot, mutation: step });
  });
  return mutations;
}

/**
 * Payload of a {@link FILE_DELETION_EVENT_TYPE} event. The event itself names
 * the namespace and the deleted record. `principalId` is the account that
 * deleted the record in its own namespace; null means no such account could be
 * mapped, and the event must stay pending rather than delete anything.
 */
export type FileDeletionEventPayload = {
  fileId: string;
  principalId: string | null;
};

/** The runtime and regional database used to settle file deletion commit events. */
export interface DrainFileDeletionEventsInput {
  database: Adapter;
  secret: readonly string[];
  getFileFn: CreateFileDeletionCascadeInput['getFileFn'];
  limit?: number;
  now?: () => number;
}

/** A file and its authorized account, taken only from a verified deletion event. */
function eventFile(event: DatafnCommitEvent): Pick<PendingFileDeletion, 'fileId' | 'principalId'> | null {
  const { type, resource, namespace, payload } = event;
  if (type !== FILE_DELETION_EVENT_TYPE || resource !== FILE_RESOURCE || !isRecord(payload)) return null;
  const { fileId, principalId } = payload;
  if (!isFileId(fileId) || !isFileId(principalId) || resolveAccountUserNamespace(principalId) !== namespace) return null;
  return { fileId, principalId };
}

/**
 * Settles due events with a fresh reference check before every FileFn attempt.
 * DataFn replays an authorized decision after interruption, so delivery takes
 * the namespace fence again and holds it through FileFn's call. A reference
 * committed before delivery wins, including one written after authorization.
 * An event exists only once its deletion committed, so a record that reuses
 * the deleted id keeps the file only when it points at that same file.
 */
export function drainFileDeletionEvents(input: DrainFileDeletionEventsInput): Promise<DrainCommitEventsResult> {
  const { database, secret, getFileFn, limit, now } = input;
  const transactionOptions = database.rawSql?.dialect === 'postgres'
    ? { isolationLevel: 'read_committed' as const }
    : undefined;
  return drainCommitEvents(database, {
    secret,
    limit,
    now,
    async resolve(event, { db }) {
      const file = eventFile(event);
      if (!file) return { action: 'defer', delayMs: RETRY_MAX_MS };
      return await hasFileReference(scopeFileRecords(db), event.namespace, file.fileId)
        ? { action: 'skip' }
        : { action: 'cleanup' };
    },
    async deliver(event) {
      const file = eventFile(event);
      if (!file) throw new Error('File deletion event has no authorized account');
      const fileFn = await getFileFn();
      if (!fileFn) throw new Error('FileFn is not configured for this region');
      await ensureCommitEventTables(database, event.namespace);
      await database.transaction(async (trx) => {
        await takeCommitEventFence(trx, event.namespace);
        const records = scopeFileRecords(trx);
        if (await hasFileReference(records, event.namespace, file.fileId)) return;
        await deleteOwnedFile(fileFn, file);
      }, transactionOptions);
    }
  });
}

/**
 * Schedules FileFn deletions as DataFn commit events, stored in the same
 * database transaction as the record's deletion. It replaces
 * {@link FileDeletionCascade.capture} and `settle` as the producer; a server
 * runs one or the other, never both.
 */
export interface FileDeletionEvents {
  /** Commit events plugin to install on the DataFn server. */
  plugin: DatafnCommitEventsPlugin;
  /**
   * The database to give the DataFn server: a write that sets the file of a
   * record its request also deletes keeps that file and the one it replaced,
   * in the write's own transaction, until a deletion of that record commits.
   */
  observe(database: Adapter): Adapter;
  /** Runs one DataFn request, so its writes know its account and which records it deletes. */
  track<T>(request: () => Promise<T>): Promise<T>;
  /** Reads which records the current request deletes; call it only once the request is authorized. */
  authorize(request: AuthorizedFileWrite): void;
  /**
   * Drops the files the current request kept for a deletion DataFn refused for
   * good, so a later deletion does not owe them. Files of a deletion that can
   * still be retried stay. Never rejects: the write is already answered, and a
   * file left behind only adds an event, which deletes nothing by itself.
   */
  settle(database: Adapter, response: Response): Promise<void>;
}

/** A DataFn write the server accepted. */
export interface AuthorizedFileWrite {
  action: DataFnAction;
  payload: unknown;
  /** Namespace the write runs in. */
  namespace: string;
  /**
   * The account whose files the request may delete. Null marks a caller
   * `/files` would refuse, such as an app-scoped token: its deletions are
   * stored without an account.
   */
  principalId: string | null;
}

/** One deletion a request asks for; `key` stays the same when the client sends it again. */
interface RequestedDeletion {
  key: string;
  write: FileRecordWrite;
  /** DataFn checks an `if` first, and refuses the deletion when the record is gone. `push` ignores it. */
  guarded: boolean;
}

/**
 * The files one write kept, as stored. Guarded ones belong to the deletions of
 * their own request: a guard may still refuse those, and then nothing is owed.
 */
interface KeptFiles {
  files: string[];
  guarded: boolean;
}

/** The DataFn request running in the current async context. */
interface FileDeletionRequest {
  authorized?: AuthorizedFileWrite;
  /** The deletions the request asks for, by `file` record, in request order. */
  deletes: Map<string, RequestedDeletion[]>;
  /** Records whose files the request kept and no deletion took since. */
  kept: Set<string>;
}

/**
 * Creates the commit event producer. `secret` seals each event; the first
 * entry of a list seals new events and the others still verify older ones. A
 * deletion stores one event for the record's `fileId` and one for each file
 * an applied write set or replaced on the record in a request that also asked
 * to delete it, even when another request changed the file in between or a
 * retry makes the deletion. An event that
 * cannot be stored rolls the deletion back. A deletion with no authority, or
 * by an account outside the record's namespace, is stored without a principal
 * so it stays recoverable.
 */
export function createFileDeletionEvents(secret: readonly string[]): FileDeletionEvents {
  const requests = new AsyncLocalStorage<FileDeletionRequest>();
  const transactions = new AsyncLocalStorage<TransactionAdapter>();
  return {
    plugin: datafnCommitEventsPlugin({
      resources: [FILE_RESOURCE],
      secret,
      async onDelete({ namespace, id, record, enqueueCommitEvent }) {
        const trx = transactions.getStore();
        const request = requests.getStore();
        const keys = request?.deletes.get(id)?.map(({ key }) => key) ?? [];
        const owed = new Set(trx ? await takeKeptFiles(trx, namespace, id, keys) : []);
        request?.kept.delete(id);
        if (isFileId(record.fileId)) owed.add(record.fileId);
        const principalId = request?.authorized?.principalId;
        const mapped = typeof principalId === 'string' &&
          resolveAccountUserNamespace(principalId) === namespace;
        for (const fileId of owed) {
          const payload: FileDeletionEventPayload = {
            fileId,
            principalId: mapped ? principalId : null
          };
          await enqueueCommitEvent({ type: FILE_DELETION_EVENT_TYPE, payload });
        }
      }
    }),
    observe: (database) => withOverrides(database, {
      transaction: (callback, options) => database.transaction((trx) => {
        const request = requests.getStore();
        return transactions.run(trx, () =>
          callback(request?.deletes.size ? keepFiles(trx, request) : trx));
      }, options)
    }),
    track: (request) => requests.run({ deletes: new Map(), kept: new Set() }, request),
    authorize(authorized) {
      const request = requests.getStore();
      if (!request) return;
      request.authorized = authorized;
      for (const { mutation, write } of fileRecordWrites(authorized.action, authorized.payload)) {
        if (mutation.operation !== 'delete') continue;
        const guarded = authorized.action !== 'push' && Boolean(mutation.if);
        const deletion = { key: deletionKey(mutation), write, guarded };
        const earlier = request.deletes.get(write.recordId);
        if (earlier) earlier.push(deletion);
        else request.deletes.set(write.recordId, [deletion]);
      }
    },
    async settle(database, response) {
      const request = requests.getStore();
      if (!request?.authorized || request.deletes.size === 0) return;
      const { action, payload, namespace } = request.authorized;
      const body: unknown = await response.clone().json().catch(() => undefined);
      const applied = appliedWrites(action, payload, body);
      const refused = refusedWrites(action, payload, body);
      try {
        for (const [recordId, deletions] of request.deletes) {
          if (!request.kept.has(recordId) && !deletions.some(({ write }) => refused(write))) continue;
          await settleKeptFiles(database, namespace, recordId, deletions, ({ write }) =>
            applied(write) || refused(write));
        }
      } catch {
        return;
      }
    }
  };
}

/** Identifies a deletion across retries; one without client and mutation id counts as new each time. */
function deletionKey({ clientId, mutationId }: Record<string, unknown>): string {
  return clientId && mutationId ? JSON.stringify([clientId, mutationId]) : randomUUID();
}

/** The transaction handle, keeping each file its writes set or replace on a record `request` deletes. */
function keepFiles(trx: TransactionAdapter, request: FileDeletionRequest): TransactionAdapter {
  const keep = async (
    { model, namespace }: Pick<CreateParams, 'model' | 'namespace'>,
    recordId: unknown,
    fileIds: unknown[]
  ): Promise<void> => {
    const files = [...new Set(fileIds.filter(isFileId))];
    if (model !== FILE_RESOURCE || !namespace || files.length === 0) return;
    const deletions = request.deletes.get(String(recordId));
    const deletion = deletions?.at(-1);
    if (!deletions || !deletion) return;
    const guarded = deletions.every((requested) => requested.guarded);
    await addKeptFiles(trx, namespace, String(recordId), deletion.key, { files, guarded });
    request.kept.add(String(recordId));
  };
  /** Reads the file before a write when its predicates can match a record slated for deletion. */
  const stored = ({ model, where, namespace }: Parameters<TransactionAdapter['findOne']>[0]) => {
    if (model !== FILE_RESOURCE) return null;
    if (where.every(({ connector }) => connector !== 'OR')) {
      const id = where.find(({ field, operator }) => field === 'id' && operator === 'eq')?.value;
      if (typeof id === 'string' && !request.deletes.has(id)) return null;
    }
    return trx.findOne<Record<string, unknown>>({ model, where, namespace });
  };
  return withOverrides(trx, {
    create: async (params) => {
      await keep(params, params.data.id, [params.data.fileId]);
      return trx.create(params);
    },
    update: async (params) => {
      const record = params.data.fileId === undefined ? null : await stored(params);
      if (record) await keep(params, record.id, [record.fileId, params.data.fileId]);
      return trx.update(params);
    },
    upsert: async (params) => {
      const record = await stored(params);
      if (!record) await keep(params, params.create.id, [params.create.fileId]);
      else if (params.update.fileId !== undefined) {
        await keep(params, record.id, [record.fileId, params.update.fileId]);
      }
      return trx.upsert(params);
    }
  });
}

/**
 * Finds the rows that keep a record's files, one per write, or only those of
 * the deletion `key`. They live in DataFn's receipt table, which an account's
 * erasure clears; DataFn names no client on its own receipts, so the two never
 * meet.
 */
function keptFiles(namespace: string, recordId: string, key?: string) {
  const where = [
    { field: 'namespace', op: 'eq' as const, value: namespace },
    { field: 'client_id', op: 'eq' as const, value: `${KEPT_FILES_KEY}:${recordId}` }
  ];
  return key === undefined ? where : [...where, { field: 'mutation_id', op: 'eq' as const, value: key }];
}

async function addKeptFiles(
  trx: TransactionAdapter,
  namespace: string,
  recordId: string,
  key: string,
  kept: KeptFiles
): Promise<void> {
  await trx.internal.create(RECEIPTS_TABLE, {
    id: `${KEPT_FILES_KEY}:${randomUUID()}`,
    namespace,
    client_id: `${KEPT_FILES_KEY}:${recordId}`,
    mutation_id: key,
    result: JSON.stringify(kept),
    created_at: new Date().toISOString()
  });
}

/**
 * Removes and returns a record's kept files, in the transaction that deletes
 * the record. Guarded ones are left unless one of the deletions `keys` kept them.
 */
async function takeKeptFiles(
  trx: TransactionAdapter,
  namespace: string,
  recordId: string,
  keys: string[]
): Promise<string[]> {
  const rows = (await trx.internal.findMany(RECEIPTS_TABLE, keptFiles(namespace, recordId)))
    .map((row) => ({ id: row.id, key: String(row.mutation_id), ...(JSON.parse(String(row.result)) as KeptFiles) }))
    .filter(({ key, guarded }) => !guarded || keys.includes(key));
  if (rows.length > 0) {
    await trx.internal.delete(RECEIPTS_TABLE, [{ field: 'id', op: 'in', value: rows.map(({ id }) => id) }]);
  }
  return rows.flatMap(({ files }) => files);
}

/**
 * Drops the files kept for the settled deletions of a record. When another of
 * the request's deletions can still be retried, they stay for that one.
 */
async function settleKeptFiles(
  database: Adapter,
  namespace: string,
  recordId: string,
  deletions: RequestedDeletion[],
  settled: (deletion: RequestedDeletion) => boolean
): Promise<void> {
  const open = deletions.filter((deletion) => !settled(deletion)).map(({ key }) => key);
  const next = open.at(-1);
  for (const key of new Set(deletions.filter(settled).map((deletion) => deletion.key))) {
    if (open.includes(key)) continue;
    const where = keptFiles(namespace, recordId, key);
    if (next === undefined) await database.internal.delete(RECEIPTS_TABLE, where);
    else await database.internal.update(RECEIPTS_TABLE, where, { mutation_id: next });
  }
}

/** `target` with some members replaced; the others run on the target itself, which may use private state. */
function withOverrides<T extends object>(target: T, overrides: Partial<T>): T {
  return new Proxy(target, {
    get(object, property) {
      if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
      const value: unknown = Reflect.get(object, property, object);
      return typeof value === 'function' ? value.bind(object) : value;
    }
  });
}

function isFileId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Creates the commit events plugin for `request` mode. It stores no events:
 * DataFn only takes its write fence, so the writes of one account run one
 * after the other and a repeated write finds its receipt inside the
 * transaction. The secret seals nothing here. It is random, differs between
 * processes without harm, and is neither stored nor logged.
 */
export function createWriteFence(): DatafnCommitEventsPlugin {
  return datafnCommitEventsPlugin({
    resources: [FILE_RESOURCE],
    secret: `${randomUUID()}${randomUUID()}`,
    onDelete: () => undefined
  });
}

/** Pending file deletion events, by whether they name the account whose file they may delete. */
export interface PendingFileDeletionEvents {
  withAccount: number;
  /** Events a drain cannot decide, so they stay pending until someone handles them. */
  withoutAccount: number;
}

/** Counts the file deletion events still stored in the regional sync database, a page at a time. */
export async function countPendingFileDeletionEvents(
  database: Adapter
): Promise<PendingFileDeletionEvents> {
  await ensureCommitEventTables(database);
  const count: PendingFileDeletionEvents = { withAccount: 0, withoutAccount: 0 };
  let after = '';
  for (;;) {
    const events = await database.internal.findMany(COMMIT_EVENTS_TABLE, [
      { field: 'type', op: 'eq', value: FILE_DELETION_EVENT_TYPE },
      { field: 'id', op: 'gt', value: after }
    ], { orderBy: 'id', limit: COUNT_PAGE_SIZE });
    for (const event of events) {
      const payload = JSON.parse(String(event.payload)) as FileDeletionEventPayload;
      count[payload.principalId === null ? 'withoutAccount' : 'withAccount'] += 1;
    }
    if (events.length < COUNT_PAGE_SIZE) return count;
    after = String(events[events.length - 1].id);
  }
}

/**
 * True when `FILEFN_DELETION_MODE` selects the commit event producer, the only
 * one that needs `DATAFN_COMMIT_EVENT_SECRET`.
 */
export function isCommitDeletionMode(env: { FILEFN_DELETION_MODE?: string }): boolean {
  return env.FILEFN_DELETION_MODE?.trim().toLowerCase() === 'commit';
}

/**
 * Reads the file deletion producer from `FILEFN_DELETION_MODE`. Unset, blank
 * or `request` keeps the request-time producer and returns undefined;
 * `commit` returns the comma-separated secrets in
 * `DATAFN_COMMIT_EVENT_SECRET`. Any other mode throws, and
 * {@link createFileDeletionEvents} rejects a missing or short secret, so a
 * misconfigured service fails instead of losing deletions.
 */
export function readCommitDeletionSecrets(
  env: Record<string, string | undefined>
): string[] | undefined {
  if (!isCommitDeletionMode(env)) {
    if (/^\s*(request\s*)?$/i.test(env.FILEFN_DELETION_MODE ?? '')) return undefined;
    throw new Error('FILEFN_DELETION_MODE must be request or commit');
  }
  return (env.DATAFN_COMMIT_EVENT_SECRET ?? '')
    .split(',')
    .map((secret) => secret.trim())
    .filter(Boolean);
}

/** Exponential backoff after `attempts` failures: one minute doubling up to a day. */
export function retryDelayMs(attempts: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** Math.min(attempts - 1, 20), RETRY_MAX_MS);
}

/** A failure's name and message, cut to the length the retry tables store. */
export function describeError(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.slice(0, MAX_ERROR_LENGTH);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
