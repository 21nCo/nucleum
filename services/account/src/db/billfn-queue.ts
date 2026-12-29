import type { Adapter } from '@superfunctions/db';
import { DatabaseQueueAdapter } from '@superfunctions/queue';

/** Builds the BillFn reconciliation queue on the regional account database adapter. */
export function createBillfnQueue<Payload>(adapter: Adapter): DatabaseQueueAdapter<Payload> {
  return new DatabaseQueueAdapter<Payload>({
    db: adapter,
    tableName: 'queue_billfn_jobs'
  });
}
