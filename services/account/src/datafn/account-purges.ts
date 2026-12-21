import type { FileFn } from '@filefn/server';
import { NotFoundError, type Adapter, type WhereClause } from '@superfunctions/db';
import type { AccountOwnedFiles } from '../files/server.js';
import type { SyncServer } from './server.js';
import {
  deleteOwnedFile,
  describeError,
  FILE_DELETIONS_MODEL,
  retryDelayMs
} from './file-deletions.js';
import { resolveAccountUserNamespace } from './namespace.js';

/** Model of the pending account purge table in the regional sync database. */
export const ACCOUNT_PURGES_MODEL = 'accountPurges';

const PURGE_LEASE_MS = 30 * 60 * 1000;
const SETTLE_MS = 15 * 60 * 1000;
const DELETION_GRACE_MS = 60 * 60 * 1000;
const DEFAULT_RUN_LIMIT = 20;
const MAX_ERASE_CALLS = 3;
const FILE_BATCH_SIZE = 100;
const MAX_FILE_BATCHES = 20;

/** What happened to one pending purge in a run. */
export type AccountPurgeOutcome = 'purged' | 'waiting' | 'dropped' | 'retrying';

/** Totals from one purge run. */
export type AccountPurgeRunResult = Record<AccountPurgeOutcome, number>;

/** The region's FileFn, with owner-scoped access to its tables. */
export interface AccountPurgeFiles {
  fileFn: FileFn;
  owned: AccountOwnedFiles;
}

/** Dependencies of the account purge queue. */
export interface CreateAccountPurgesInput {
  /** Unscoped regional sync database holding the purge and file-deletion tables. */
  database: () => Promise<Adapter>;
  /** Region whose jobs this queue writes and runs. */
  regionId: string;
  /** The region's sync server, whose `eraseNamespace` removes the DataFn data and search entries. */
  getSyncServer: () => Promise<SyncServer>;
  /** The region's files, or null when the region stores none. */
  getFiles: () => Promise<AccountPurgeFiles | null>;
  /** True while AuthFn still holds the account; a purge never runs for a live account. */
  accountExists: (principalId: string) => Promise<boolean>;
  /** Receives purge failures; it must not throw. */
  onError?: (error: unknown, context: { attempts: number }) => void;
  /** Clock override for tests. */
  now?: () => number;
}

/**
 * Durable purge of a deleted account's regional data. `enqueue` records the
 * purge before AuthFn deletes the account; `runDue` runs it once the account
 * has been gone for fifteen minutes, long enough for writes admitted before
 * the deletion to finish. A purge erases the account's DataFn namespace
 * without change-log tombstones (which also removes its search entries),
 * deletes every FileFn file the account owns with its stored objects and its
 * completed upload sessions, and clears its pending file deletions. It is
 * finished only when a DataFn erase and an owner-scoped FileFn read both
 * report nothing left; otherwise it is retried with exponential backoff.
 */
export interface AccountPurges {
  /**
   * Records the purge owed for `principalId`, or refreshes one already
   * recorded. Rejects when the row cannot be written, so the caller can
   * refuse the account deletion instead of leaving its data behind.
   */
  enqueue(principalId: string): Promise<void>;
  /**
   * Runs up to `limit` due purges of this region, oldest first. Each row is
   * claimed with a fresh lease first, so overlapping runs never purge the
   * same account at once. A purge whose account still exists waits for the
   * deletion to finish and is dropped an hour after it was recorded, unless
   * a newer deletion refreshed it meanwhile.
   */
  runDue(options?: { limit?: number }): Promise<AccountPurgeRunResult>;
}

/** Creates the account purge queue over the regional sync database. */
export function createAccountPurges(input: CreateAccountPurgesInput): AccountPurges {
  const now = input.now ?? Date.now;

  const report = (error: unknown, attempts: number): void => {
    try {
      input.onError?.(error, { attempts });
    } catch {
      return;
    }
  };

  const eraseUntilEmpty = async (namespace: string): Promise<void> => {
    const server = await input.getSyncServer();
    for (let call = 0; call < MAX_ERASE_CALLS; call += 1) {
      const result = await server.eraseNamespace(namespace, { tombstones: false });
      if (
        result.total === 0 &&
        result.pendingPlanParts === 0 &&
        result.pendingDirectoryTasks === 0
      ) {
        return;
      }
    }
    throw new Error(`DataFn erase of ${namespace} still reports data left`);
  };

  /** Deletes the owner's files a batch at a time; a run that stops early resumes where it left off. */
  const deleteOwnedFiles = async (principalId: string): Promise<void> => {
    const files = await input.getFiles();
    if (!files) return;
    for (let batch = 0; batch < MAX_FILE_BATCHES; batch += 1) {
      const fileIds = await files.owned.listFileIds(principalId, FILE_BATCH_SIZE);
      if (fileIds.length === 0) {
        await files.owned.deleteCompletedUploads(principalId);
        return;
      }
      for (const fileId of fileIds) {
        if ((await deleteOwnedFile(files.fileFn, { principalId, fileId })) === 'kept') {
          throw new Error(`FileFn refused to delete a file ${principalId} owns`);
        }
      }
    }
    throw new Error(`FileFn still holds files ${principalId} owns`);
  };

  /**
   * Updates or deletes the claimed row only while it is the version this run
   * claimed; false when a newer deletion refreshed it meanwhile.
   */
  const settleClaimed = async (
    database: Adapter,
    claimed: WhereClause[],
    data?: Record<string, unknown>
  ): Promise<boolean> => {
    try {
      if (data) await database.update({ model: ACCOUNT_PURGES_MODEL, where: claimed, data });
      else await database.delete({ model: ACCOUNT_PURGES_MODEL, where: claimed });
      return true;
    } catch (error) {
      if (error instanceof NotFoundError) return false;
      throw error;
    }
  };

  const purgeOne = async (
    database: Adapter,
    row: Record<string, unknown>,
    leaseUntil: number
  ): Promise<AccountPurgeOutcome> => {
    const principalId = String(row.principalId);
    const createdAt = Number(row.createdAt);
    const claimed: WhereClause[] = [
      { field: 'principalId', operator: 'eq', value: principalId },
      { field: 'createdAt', operator: 'eq', value: row.createdAt },
      { field: 'nextAttemptAt', operator: 'eq', value: leaseUntil }
    ];
    const attempts = Number(row.attempts ?? 0) + 1;
    try {
      const exists = await input.accountExists(principalId);
      if (exists && now() >= createdAt + DELETION_GRACE_MS) {
        return (await settleClaimed(database, claimed)) ? 'dropped' : 'waiting';
      }
      if (exists || now() < createdAt + SETTLE_MS) {
        const wakeAt = createdAt + (exists ? DELETION_GRACE_MS : SETTLE_MS);
        await settleClaimed(database, claimed, { nextAttemptAt: wakeAt });
        return 'waiting';
      }
      await eraseUntilEmpty(String(row.namespace));
      await deleteOwnedFiles(principalId);
      await database.deleteMany({
        model: FILE_DELETIONS_MODEL,
        where: [{ field: 'principalId', operator: 'eq', value: principalId }]
      });
      await database.delete({
        model: ACCOUNT_PURGES_MODEL,
        where: [{ field: 'principalId', operator: 'eq', value: principalId }]
      });
      return 'purged';
    } catch (error) {
      report(error, attempts);
      try {
        await settleClaimed(database, claimed, {
          attempts,
          nextAttemptAt: now() + retryDelayMs(attempts),
          lastError: describeError(error)
        });
      } catch (updateError) {
        report(updateError, attempts);
      }
      return 'retrying';
    }
  };

  /**
   * Moves a due row's lease forward in one conditional update and returns
   * the lease's end; null when another run claimed or settled it first.
   */
  const claim = async (
    database: Adapter,
    row: Record<string, unknown>
  ): Promise<number | null> => {
    const leaseUntil = now() + PURGE_LEASE_MS;
    try {
      await database.update({
        model: ACCOUNT_PURGES_MODEL,
        where: [
          { field: 'principalId', operator: 'eq', value: row.principalId },
          { field: 'nextAttemptAt', operator: 'eq', value: row.nextAttemptAt }
        ],
        data: { nextAttemptAt: leaseUntil }
      });
      return leaseUntil;
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  };

  const refresh = async (database: Adapter, principalId: string): Promise<boolean> => {
    const createdAt = now();
    try {
      await database.update({
        model: ACCOUNT_PURGES_MODEL,
        where: [{ field: 'principalId', operator: 'eq', value: principalId }],
        data: { regionId: input.regionId, nextAttemptAt: createdAt, createdAt }
      });
      return true;
    } catch (error) {
      if (error instanceof NotFoundError) return false;
      throw error;
    }
  };

  return {
    async enqueue(principalId) {
      const database = await input.database();
      if (await refresh(database, principalId)) return;
      const createdAt = now();
      try {
        await database.create({
          model: ACCOUNT_PURGES_MODEL,
          data: {
            principalId,
            namespace: resolveAccountUserNamespace(principalId),
            regionId: input.regionId,
            attempts: 0,
            nextAttemptAt: createdAt,
            lastError: null,
            createdAt
          }
        });
      } catch (error) {
        if (await refresh(database, principalId)) return;
        throw error;
      }
    },
    async runDue(options = {}) {
      const database = await input.database();
      const rows = await database.findMany<Record<string, unknown>>({
        model: ACCOUNT_PURGES_MODEL,
        where: [
          { field: 'regionId', operator: 'eq', value: input.regionId },
          { field: 'nextAttemptAt', operator: 'lte', value: now() }
        ],
        orderBy: [{ field: 'nextAttemptAt', direction: 'asc' }],
        limit: options.limit ?? DEFAULT_RUN_LIMIT
      });
      const result: AccountPurgeRunResult = { purged: 0, waiting: 0, dropped: 0, retrying: 0 };
      for (const row of rows) {
        const leaseUntil = await claim(database, row);
        if (leaseUntil === null) continue;
        result[await purgeOne(database, row, leaseUntil)] += 1;
      }
      return result;
    }
  };
}

/**
 * Hourly cron step: runs the region's due account purges and logs the
 * totals. Failed purges stay queued with backoff and are reported through
 * the queue's `onError`, so only a failure to read the queue rejects.
 */
export async function runScheduledAccountPurges(
  services: { runAccountPurges: () => Promise<AccountPurgeRunResult> },
  logger: { info(message: string, context?: Record<string, unknown>): void }
): Promise<void> {
  const result = await services.runAccountPurges();
  logger.info('nucleus account purges run', { ...result });
}
