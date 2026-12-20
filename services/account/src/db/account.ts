import { drizzleAdapter } from '@superfunctions/db/adapters/drizzle';
import { DatabaseQueueAdapter } from '@superfunctions/queue';
import { drizzle } from 'drizzle-orm/postgres-js';
import type { Sql } from 'postgres';
import * as authSchema from './generated/authfn-schema.js';

/** Shares the regional Postgres connection between account data access and durable queues. */
export function createAccountDatabase(sql: Sql) {
  const db = drizzle(sql, { schema: authSchema });
  const adapter = drizzleAdapter({ db, dialect: 'postgres' });

  return {
    adapter,
    /** Opens the reconciliation queue managed by the BillFn migration history. */
    createBillfnQueue<Payload>() {
      return new DatabaseQueueAdapter<Payload>({
        db: adapter,
        tableName: 'queue_billfn_jobs'
      });
    },
    close: async () => {
      await sql.end({ timeout: 1 });
    }
  };
}
