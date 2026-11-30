import type { ConditionalKVStoreAdapter } from '@superfunctions/db';

/**
 * An atomic conditional KV store over `values`, so a test can read and seed
 * the records it holds. Every write is atomic, as in a single-threaded event
 * loop; entries never expire.
 */
export function createMapAtomicKv(values = new Map<string, string>()): ConditionalKVStoreAdapter {
  return {
    get: async (key: string) => values.get(key) ?? null,
    set: async ({ key, value }: { key: string; value: string }) => { values.set(key, value); },
    delete: async (key: string) => { values.delete(key); },
    setIfAbsent: async ({ key, value }: { key: string; value: string }) => {
      const existing = values.get(key);
      if (existing !== undefined) return { inserted: false, existing };
      values.set(key, value);
      return { inserted: true };
    },
    compareAndSet: async ({ key, expected, value }: { key: string; expected: string | null; value: string }) => {
      const existing = values.get(key) ?? null;
      if (existing !== expected) return { updated: false, ...(existing === null ? {} : { existing }) };
      values.set(key, value);
      return { updated: true };
    }
  } as unknown as ConditionalKVStoreAdapter;
}
