import type { FileFn } from '@filefn/server';
import { NotFoundError, type Adapter, type WhereClause } from '@superfunctions/db';
import { DISCOUNT_TIER_MODEL } from '../billing/eligibility/discount-tiers.schema.js';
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

/**
 * How long a purge waits after a run first finds the account gone. Every write
 * that may have started before the deletion must finish within it.
 */
export const ACCOUNT_PURGE_SETTLE_MS = 15 * 60 * 1000;

const PURGE_LEASE_MS = 30 * 60 * 1000;
const DELETION_GRACE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RUN_LIMIT = 20;
const MAX_ERASE_CALLS = 3;
const BATCH_SIZE = 100;
const MAX_FILE_DELETIONS_PER_RUN = 200;
const MAX_UPLOAD_BATCHES = 5;

/** What happened to one pending purge in a run. */
export type AccountPurgeOutcome = 'purged' | 'continuing' | 'waiting' | 'dropped' | 'retrying';

/** Totals from one purge run. */
export type AccountPurgeRunResult = Record<AccountPurgeOutcome, number>;

/**
 * The region's file tables, with its FileFn when storage is configured. A
 * region with file tables but no storage cannot delete files, so a purge that
 * finds owned files there is retried rather than finished.
 */
export interface AccountPurgeFiles {
  fileFn: FileFn | null;
  owned: AccountOwnedFiles;
}

/** Dependencies of the account purge queue. */
export interface CreateAccountPurgesInput {
  /** Unscoped regional sync database holding the purge and file-deletion tables. */
  database: () => Promise<Adapter>;
  /** Regional account database, whose discount tier row of the account a purge deletes. */
  accountDatabase?: Adapter;
  /** Region whose jobs this queue writes and runs. */
  regionId: string;
  /** The region's sync server, whose `eraseNamespace` removes the DataFn data and search entries. */
  getSyncServer: () => Promise<SyncServer>;
  /** The region's files, or null when the region has no file tables. */
  getFiles: () => Promise<AccountPurgeFiles | null>;
  /** True while AuthFn still holds the account; a purge never runs for a live account. */
  accountExists: (principalId: string) => Promise<boolean>;
  /**
   * Tombstones the account's identity placement. A rejection keeps the purge
   * queued but does not hold up the data cleanup, and a failed cleanup does
   * not hold up the tombstone.
   */
  retireIdentityPlacement?: (principalId: string) => Promise<void>;
  /** Receives purge failures; it must not throw. */
  onError?: (error: unknown, context: { attempts: number }) => void;
  /** Clock override for tests. */
  now?: () => number;
}

/**
 * Durable purge of a deleted account's regional data. `enqueue` records the
 * purge before AuthFn deletes the account; `runDue` runs it fifteen minutes
 * after a run first finds the account gone, long enough for writes admitted
 * before the deletion to finish. A purge erases the account's DataFn namespace
 * without change-log tombstones (which also removes its search entries),
 * deletes every FileFn file the account owns with its stored objects and its
 * completed upload sessions, clears its pending file deletions, deletes its
 * discount tier and tombstones its identity placement. It is
 * finished only when a DataFn erase and an owner-scoped FileFn read both
 * report nothing left. A run deletes at most 200 files across all its purges;
 * a purge cut short by that budget or its upload batch limit continues on the
 * next run without counting a failure; any failure is
 * retried with exponential backoff.
 */
export interface AccountPurges {
  /**
   * Records the purge owed for `principalId`, or restarts one already
   * recorded (attempts, error and settle period reset). Rejects when the row cannot be written, so the caller can
   * refuse the account deletion instead of leaving its data behind.
   */
  enqueue(principalId: string): Promise<void>;
  /**
   * Runs up to `limit` due purges of this region, oldest first. Each row is
   * claimed with a fresh lease first, so overlapping runs never purge the
   * same account at once. A purge whose account still exists waits for the
   * deletion to finish and is dropped a day after it was recorded, unless a
   * newer deletion refreshed it meanwhile.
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

  /**
   * Deletes the owner's files, then its completed uploads, a batch at a time.
   * File deletions draw on `budget`, shared by every purge of one run so the
   * run stays well inside the Worker's subrequest limit (FileFn drops an
   * object delete that fails). Returns false when the budget or the upload
   * batch limit was reached with more left; the next run resumes there.
   */
  const deleteOwnedFiles = async (
    principalId: string,
    budget: { files: number }
  ): Promise<boolean> => {
    const files = await input.getFiles();
    if (!files) return true;
    for (;;) {
      if (budget.files <= 0) return false;
      const fileIds = await files.owned.listFileIds(principalId, Math.min(BATCH_SIZE, budget.files));
      if (fileIds.length === 0) break;
      if (!files.fileFn) {
        throw new Error('FileFn storage is not configured in a region holding files');
      }
      for (const fileId of fileIds) {
        budget.files -= 1;
        if ((await deleteOwnedFile(files.fileFn, { principalId, fileId })) === 'kept') {
          throw new Error(`FileFn refused to delete a file ${principalId} owns`);
        }
      }
    }
    for (let batch = 0; batch < MAX_UPLOAD_BATCHES; batch += 1) {
      if ((await files.owned.deleteCompletedUploads(principalId, BATCH_SIZE)) < BATCH_SIZE) {
        return true;
      }
    }
    return false;
  };

  /**
   * Updates or deletes the claimed row only while it is the version this run
   * claimed, so a newer deletion's refresh survives. False when an update
   * found no such row; a delete is not reported, as adapters resolve a
   * delete that matched nothing.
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
    leaseUntil: number,
    budget: { files: number }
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
      if (await input.accountExists(principalId)) {
        if (now() >= createdAt + DELETION_GRACE_MS) {
          await settleClaimed(database, claimed);
          return 'dropped';
        }
        await settleClaimed(database, claimed, { nextAttemptAt: createdAt + DELETION_GRACE_MS });
        return 'waiting';
      }
      const goneAt = row.accountGoneAt === null || row.accountGoneAt === undefined
        ? null
        : Number(row.accountGoneAt);
      if (goneAt === null || now() < goneAt + ACCOUNT_PURGE_SETTLE_MS) {
        const accountGoneAt = goneAt ?? now();
        await settleClaimed(database, claimed, {
          accountGoneAt,
          nextAttemptAt: accountGoneAt + ACCOUNT_PURGE_SETTLE_MS
        });
        return 'waiting';
      }
      const placement = await Promise.allSettled([input.retireIdentityPlacement?.(principalId)]);
      await eraseUntilEmpty(String(row.namespace));
      if (!(await deleteOwnedFiles(principalId, budget))) {
        await settleClaimed(database, claimed, { nextAttemptAt: now() });
        return 'continuing';
      }
      await database.deleteMany({
        model: FILE_DELETIONS_MODEL,
        where: [{ field: 'principalId', operator: 'eq', value: principalId }]
      });
      if (input.accountDatabase) await deleteDiscountTier(input.accountDatabase, principalId);
      if (placement[0].status === 'rejected') throw placement[0].reason;
      await settleClaimed(database, claimed);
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
        data: {
          regionId: input.regionId,
          attempts: 0,
          lastError: null,
          accountGoneAt: null,
          nextAttemptAt: createdAt,
          createdAt
        }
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
            accountGoneAt: null,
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
      const result: AccountPurgeRunResult = {
        purged: 0, continuing: 0, waiting: 0, dropped: 0, retrying: 0
      };
      const budget = { files: MAX_FILE_DELETIONS_PER_RUN };
      for (const row of rows) {
        const leaseUntil = await claim(database, row);
        if (leaseUntil === null) continue;
        result[await purgeOne(database, row, leaseUntil, budget)] += 1;
      }
      return result;
    }
  };
}

const UNDEFINED_TABLE = '42P01';

/**
 * Deletes the account's discount tier. A database without the table, whose
 * BillFn migrations have not run, holds nothing to delete. Any other failure is
 * reduced to its code, because the message of a failed query quotes the user ID
 * and the purge logs and stores what it throws.
 */
async function deleteDiscountTier(database: Adapter, userId: string): Promise<void> {
  try {
    await database.deleteMany({
      model: DISCOUNT_TIER_MODEL,
      where: [{ field: 'userId', operator: 'eq', value: userId }]
    });
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === UNDEFINED_TABLE && (await isDiscountTierTableMissing(database))) return;
    throw new Error(`The discount tier delete failed (${code ?? 'unknown'})`);
  }
}

/**
 * Whether reading the discount tier table fails because it does not exist. A
 * delete can report a missing table for another one, such as a trigger's.
 */
async function isDiscountTierTableMissing(database: Adapter): Promise<boolean> {
  try {
    await database.findMany({ model: DISCOUNT_TIER_MODEL, where: [], limit: 1 });
    return false;
  } catch (error) {
    return databaseErrorCode(error) === UNDEFINED_TABLE;
  }
}

/** The database's code for a failed statement. Drizzle keeps the database's error as the cause of its own. */
function databaseErrorCode(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  return databaseErrorCode(error.cause) ?? code;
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
