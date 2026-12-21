import type { FileFn } from '@filefn/server';
import { NotFoundError, type Adapter } from '@superfunctions/db';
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
const DELETION_GRACE_MS = 60 * 60 * 1000;
const DEFAULT_RUN_LIMIT = 20;
const MAX_ERASE_CALLS = 3;
const MAX_FILE_PASSES = 3;
const FILE_PAGE_SIZE = 100;

/** What happened to one pending purge in a run. */
export type AccountPurgeOutcome = 'purged' | 'waiting' | 'dropped' | 'retrying';

/** Totals from one purge run. */
export type AccountPurgeRunResult = Record<AccountPurgeOutcome, number>;

/** Dependencies of the account purge queue. */
export interface CreateAccountPurgesInput {
  /** Unscoped regional sync database holding the purge and file-deletion tables. */
  database: () => Promise<Adapter>;
  /** Region whose jobs this queue writes and runs. */
  regionId: string;
  /** The region's sync server, whose `eraseNamespace` removes the DataFn data and search entries. */
  getSyncServer: () => Promise<SyncServer>;
  /** Returns the region's FileFn, or null when the region stores no files. */
  getFileFn: () => Promise<FileFn | null>;
  /** True while AuthFn still holds the account; a purge never runs for a live account. */
  accountExists: (principalId: string) => Promise<boolean>;
  /** Receives purge failures; it must not throw. */
  onError?: (error: unknown, context: { attempts: number }) => void;
  /** Clock override for tests. */
  now?: () => number;
}

/**
 * Durable purge of a deleted account's regional data. `enqueue` records the
 * purge before AuthFn deletes the account; `runDue` erases the account's
 * DataFn namespace without change-log tombstones (which also removes its
 * search entries), deletes every FileFn file the account owns with its
 * stored bytes, and clears its pending file deletions. A purge is finished
 * only when a DataFn erase and a FileFn listing both report nothing left;
 * otherwise it is retried with exponential backoff.
 */
export interface AccountPurges {
  /**
   * Records the purge owed for `principalId`. Rejects when the row cannot be
   * written, so the caller can refuse the account deletion instead of
   * leaving its data behind.
   */
  enqueue(principalId: string): Promise<void>;
  /** Removes the purge for an account whose deletion failed. */
  cancel(principalId: string): Promise<void>;
  /**
   * Runs up to `limit` due purges of this region, oldest first. Each row is
   * claimed with a fresh lease first, so overlapping runs never purge the
   * same account at once. A purge whose account still exists waits for the
   * deletion to finish and is dropped an hour after it was recorded.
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

  const deleteOwnedFiles = async (principalId: string): Promise<void> => {
    const fileFn = await input.getFileFn();
    if (!fileFn) return;
    const actor = { principalId };
    for (let pass = 0; pass < MAX_FILE_PASSES; pass += 1) {
      let owned = 0;
      let cursor: string | undefined;
      do {
        const page = await fileFn.services.files.listFiles(actor, {
          limit: FILE_PAGE_SIZE,
          ...(cursor ? { cursor } : {})
        });
        for (const file of page.files) {
          if (file.ownerId !== principalId) continue;
          owned += 1;
          if ((await deleteOwnedFile(fileFn, { principalId, fileId: file.fileId })) === 'kept') {
            throw new Error(`FileFn refused to delete a file ${principalId} owns`);
          }
        }
        cursor = page.nextCursor;
      } while (cursor);
      if (owned === 0) return;
    }
    throw new Error(`FileFn still lists files ${principalId} owns`);
  };

  const purgeOne = async (
    database: Adapter,
    row: Record<string, unknown>
  ): Promise<AccountPurgeOutcome> => {
    const principalId = String(row.principalId);
    const byId = [{ field: 'principalId', operator: 'eq' as const, value: principalId }];
    const attempts = Number(row.attempts ?? 0) + 1;
    try {
      if (await input.accountExists(principalId)) {
        const settleBy = Number(row.createdAt) + DELETION_GRACE_MS;
        if (now() >= settleBy) {
          await database.delete({ model: ACCOUNT_PURGES_MODEL, where: byId });
          return 'dropped';
        }
        await database.update({
          model: ACCOUNT_PURGES_MODEL,
          where: byId,
          data: { nextAttemptAt: settleBy }
        });
        return 'waiting';
      }
      await eraseUntilEmpty(String(row.namespace));
      await deleteOwnedFiles(principalId);
      await database.deleteMany({
        model: FILE_DELETIONS_MODEL,
        where: [{ field: 'principalId', operator: 'eq', value: principalId }]
      });
      await database.delete({ model: ACCOUNT_PURGES_MODEL, where: byId });
      return 'purged';
    } catch (error) {
      report(error, attempts);
      try {
        await database.update({
          model: ACCOUNT_PURGES_MODEL,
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

  /**
   * Moves a due row's lease forward in one conditional update; false when
   * another run claimed or settled it first.
   */
  const claim = async (
    database: Adapter,
    row: Record<string, unknown>
  ): Promise<boolean> => {
    try {
      await database.update({
        model: ACCOUNT_PURGES_MODEL,
        where: [
          { field: 'principalId', operator: 'eq', value: row.principalId },
          { field: 'nextAttemptAt', operator: 'eq', value: row.nextAttemptAt }
        ],
        data: { nextAttemptAt: now() + PURGE_LEASE_MS }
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
      const createdAt = now();
      const byId = [{ field: 'principalId', operator: 'eq' as const, value: principalId }];
      const existing = await database.findOne({ model: ACCOUNT_PURGES_MODEL, where: byId });
      const schedule = { regionId: input.regionId, nextAttemptAt: createdAt, createdAt };
      if (existing) {
        await database.update({ model: ACCOUNT_PURGES_MODEL, where: byId, data: schedule });
        return;
      }
      await database.create({
        model: ACCOUNT_PURGES_MODEL,
        data: {
          principalId,
          namespace: resolveAccountUserNamespace(principalId),
          attempts: 0,
          lastError: null,
          ...schedule
        }
      });
    },
    async cancel(principalId) {
      const database = await input.database();
      await database.deleteMany({
        model: ACCOUNT_PURGES_MODEL,
        where: [{ field: 'principalId', operator: 'eq', value: principalId }]
      });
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
        if (!(await claim(database, row))) continue;
        result[await purgeOne(database, row)] += 1;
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
