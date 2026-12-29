import { bigint, index, integer, pgTable, text } from 'drizzle-orm/pg-core';

/**
 * Purges owed for deleted accounts, in the regional sync database. A row is
 * written before AuthFn deletes the account, so the deletion fails when the
 * purge cannot be recorded, and removed once the account's DataFn data,
 * change log, search entries and FileFn files are gone. `account_gone_at` is
 * when the cron first found the account deleted; the purge waits a settle
 * period from then. Rows left behind are retried by the hourly cron from
 * `next_attempt_at`.
 */
export const accountPurges = pgTable('account_purges', {
  principalId: text('principal_id').primaryKey(),
  namespace: text('namespace').notNull(),
  regionId: text('region_id').notNull(),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: bigint('next_attempt_at', { mode: 'number' }).notNull(),
  lastError: text('last_error'),
  accountGoneAt: bigint('account_gone_at', { mode: 'number' }),
  createdAt: bigint('created_at', { mode: 'number' }).notNull()
}, (table) => [
  index('account_purges_next_attempt_at_idx').on(table.nextAttemptAt)
]);
