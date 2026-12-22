import { describe, expect, it, vi } from 'vitest';
import { SearchAdapterError, type RemoveParams } from '@searchfn/adapter-opensearch';
import { withAbsentIndexDeletes } from './search-provider.js';

const params: RemoveParams = { resource: 'session', ids: ['session:test-1', 'session:test-2'] };

function bulkFailure(type: string): SearchAdapterError {
  return new SearchAdapterError(
    'INTERNAL',
    `Bulk operation failed for nucleum_test_session/session:test-1: ${JSON.stringify({ type, reason: 'test' })}`
  );
}

describe('withAbsentIndexDeletes', () => {
  it('treats a delete from a resource index that does not exist as done', async () => {
    const remove = vi.fn(async (_request: RemoveParams) => {
      throw bulkFailure('index_not_found_exception');
    });
    const adapter = withAbsentIndexDeletes({ remove });

    await expect(adapter.remove(params)).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledWith(params);
  });

  it.each([
    ['another bulk item failure', bulkFailure('es_rejected_execution_exception')],
    ['a transport failure', new Error('connect ECONNREFUSED')]
  ])('still rejects on %s', async (_label, failure) => {
    const adapter = withAbsentIndexDeletes({ remove: vi.fn(async (_request: RemoveParams) => { throw failure; }) });

    await expect(adapter.remove(params)).rejects.toBe(failure);
  });

  it('passes successful deletes through', async () => {
    const remove = vi.fn(async (_request: RemoveParams) => {});
    await withAbsentIndexDeletes({ remove }).remove(params);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
