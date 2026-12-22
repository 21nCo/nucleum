import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import { describe, expect, it, vi } from 'vitest';
import { createAccountPurges } from './account-purges.js';

const SETTLE_MS = 16 * 60 * 1000;

describe('identity placement retirement in the account purge', () => {
  it('tombstones the placement even while the data cleanup keeps failing', async () => {
    let time = Date.parse('2026-12-20T12:00:00.000Z');
    const database = memoryAdapter({ debug: false });
    const retireIdentityPlacement = vi.fn(async () => {});
    const purges = createAccountPurges({
      database: async () => database,
      regionId: 'insouth',
      getSyncServer: async () => {
        throw new Error('sync server unavailable');
      },
      getFiles: async () => null,
      accountExists: async () => false,
      retireIdentityPlacement,
      now: () => time
    });

    await purges.enqueue('user_gone');
    expect((await purges.runDue()).waiting).toBe(1);
    expect(retireIdentityPlacement).not.toHaveBeenCalled();

    time += SETTLE_MS;
    expect((await purges.runDue()).retrying).toBe(1);
    expect(retireIdentityPlacement).toHaveBeenCalledExactlyOnceWith('user_gone');
  });
});
