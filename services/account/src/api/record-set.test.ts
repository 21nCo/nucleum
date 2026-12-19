import { AsyncResource } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ConditionalKVStoreAdapter } from '@superfunctions/db';
import type { SyncContext, SyncServer } from '../datafn/server.js';
import { resolveAccountUserNamespace } from '../datafn/namespace.js';
import { createAccountTestHarness, type AccountTestHarness } from '../testing/harness.js';
import { createMapAtomicKv } from '../testing/atomic-kv.js';
import { captureNote, type CaptureNoteInput } from '../mcp/tools/capture-note.js';
import { buildNoteTree } from '../mcp/tools/note-tree.js';
import { createRecordSet, type InterfaceApiServices, type StoredTransaction } from './router.js';

const base = 'http://127.0.0.1:8787';

type Headers = Record<string, string>;
type Body = Record<string, unknown>;
type Executor = SyncServer['executor'];
interface Step { mutation: Body & { id: string; record: Body } }

let harness: AccountTestHarness;
let cookie: Headers;
let actorId: string;
let memotronWrite: Headers;
let sequence = 0;

async function call(path: string, headers: Headers, body: unknown): Promise<Response> {
  return harness.app.fetch(new Request(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body)
  }));
}

/** Builds a throwaway sign-up credential at runtime that meets the password policy. */
function generateCredential(): string {
  return [randomUUID().toUpperCase(), randomUUID(), '!'].join('');
}

async function seed(...mutations: Body[]): Promise<void> {
  const response = await call('/datafn/mutation', cookie, mutations.map((mutation) => {
    sequence += 1;
    return { version: 1, clientId: 'record-set-test', mutationId: `record-set-${sequence}`, ...mutation };
  }));
  expect(response.status, await response.clone().text()).toBe(200);
}

const encryption = (enabled: boolean) => ({
  resource: 'kv', operation: 'merge', id: 'kv:nucleum:e2ee', record: { value: { version: 1, enabled, updatedAt: 1 } }
});

/** The stored nodes with these ids, as the account's own session reads them. */
async function storedNodes(ids: readonly string[]): Promise<Body[]> {
  const response = await call('/datafn/query', cookie, {
    resource: 'node', version: 1, filters: { id: { in: [...ids] } }, limit: 100,
    metadata: { includeTrashed: true, includeArchived: true, includeAncestorInactive: true }
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return ((await response.json()) as { result: { data: Body[] } }).result.data;
}

/**
 * Services over the harness's DataFn executor that record each transact
 * call's steps and each search index update. `beforeWrite` runs once just
 * before the write's DataFn call, outside its async context (as another
 * request would), `rewrite` may change the steps that call sends, and
 * `transactionReads` the reads of the write's in-transaction check.
 */
function servicesAround(hooks: {
  beforeWrite?: () => Promise<void>;
  rewrite?: (steps: Step[]) => void;
  transactionReads?: (transaction: StoredTransaction) => StoredTransaction;
  /** Fails the write's first database transaction as unsupported, before its check runs. */
  failFirstTransaction?: boolean;
  /** Fails the first database transaction after it commits, as a connection lost before COMMIT is acknowledged. */
  loseCommitAcknowledgement?: boolean;
  /** Fails the first read of the encryption setting, before the write reaches DataFn. */
  encryptionReadFailsOnce?: boolean;
  /**
   * Sends each step as a transact call of its own and stops at the first
   * failed one, as DataFn retries a transact call when its transaction is
   * unsupported from the start: each step then runs, and is checked, in a
   * database transaction of its own.
   */
  stepwise?: boolean;
  idempotencyStore?: ConditionalKVStoreAdapter;
  /** Fails every search index update, as an unavailable search provider would. */
  indexFails?: boolean;
  /** Fails every search index upsert; removals still apply. */
  upsertFails?: boolean;
  /**
   * Runs once at the first search index update, before it applies and
   * outside the write's async context: as another request committing (and
   * updating `index` itself) between the write's read and its index update.
   */
  beforeIndex?: (index: Map<string, Body>) => Promise<void>;
  /** Reports every failed step as a PostgreSQL sync database does a duplicate insert: an internal failed query. */
  failsAsPostgres?: boolean;
  /**
   * Makes an upsert (the first, or the `partialUpsertAt`-th) store only its
   * first document, run this outside the write's async context, and then
   * fail, as a bulk request whose other items failed.
   */
  partialUpsert?: () => Promise<void>;
  partialUpsertAt?: number;
  /** Fails every read of the encryption setting made after an upsert was sent. */
  encryptionReadFails?: boolean;
  /** Fails every search index removal, after recording its ids in `removalAttempts`. */
  deleteFails?: boolean;
  /** Fails every stored read of the set made after an upsert was sent. */
  storedReadFails?: boolean;
  /** The search index to update, so two calls can share one. */
  index?: Map<string, Body>;
  /**
   * Runs the n-th entry at the n-th upsert, before it applies and outside
   * the write's async context, as `beforeIndex` runs at the first update.
   */
  beforeUpserts?: ((index: Map<string, Body>) => Promise<void>)[];
} = {}) {
  const transacts: Step[][] = [];
  /** Every lookup of stored records or the encryption setting, by resource and id, in order. */
  const lookups: string[] = [];
  /** Every document upserted, in order. */
  const indexed: Body[] = [];
  /** The ids of every document removed, in order. */
  const unindexed: string[] = [];
  /** The search index as the updates leave it, by id. */
  const index = hooks.index ?? new Map<string, Body>();
  /** The ids of every removal sent to the search index, whether it applied or failed. */
  const removalAttempts: string[] = [];
  /** Every message logged through `logError`, in order. */
  const logged: string[] = [];
  let upsertSent = false;
  let upsertCount = 0;
  let partialUpsert = hooks.partialUpsert ?? null;
  let beforeIndex = hooks.beforeIndex ?? null;
  let beforeWrite = hooks.beforeWrite ?? null;
  let failTransaction = hooks.failFirstTransaction === true;
  let loseAcknowledgement = hooks.loseCommitAcknowledgement === true;
  let failEncryptionRead = hooks.encryptionReadFailsOnce === true;
  const checks = { count: 0 };
  const outside = AsyncResource.bind((run: () => Promise<void>) => run());
  const services: InterfaceApiServices = {
    authenticate: (request) => harness.services.auth.provider.authenticate(request),
    readStored: async (resource, id, namespace) => {
      lookups.push(`${resource}:${id}`);
      if (hooks.encryptionReadFails && upsertSent && id === 'kv:nucleum:e2ee') throw new Error('kv store unavailable');
      if (failEncryptionRead && id === 'kv:nucleum:e2ee') {
        failEncryptionRead = false;
        throw new Error('kv store unavailable');
      }
      return harness.services.readSyncRecord(resource, id, namespace);
    },
    findStored: async (resource, where, namespace) => {
      lookups.push(resource);
      if (hooks.storedReadFails && upsertSent && resource === 'node') throw new Error('sync database unavailable');
      return harness.services.findSyncRecords(resource, where, namespace);
    },
    inWriteTransaction: async (check, write) => {
      const committed = await harness.services.inSyncWriteTransaction(async (transaction) => {
        if (failTransaction) {
          failTransaction = false;
          throw new Error('savepoints not supported');
        }
        checks.count += 1;
        await check(hooks.transactionReads ? hooks.transactionReads(transaction) : transaction);
      }, write);
      if (loseAcknowledgement) {
        loseAcknowledgement = false;
        throw new Error('connection lost before COMMIT was acknowledged');
      }
      return committed;
    },
    ...(hooks.idempotencyStore ? { idempotencyStore: hooks.idempotencyStore } : {}),
    getSearchIndex: () => ({ provider: { updateIndices: async (update) => {
      if (update.operation === 'delete') removalAttempts.push(...(update.records as Body[]).map((record) => String(record.id)));
      else {
        upsertSent = true;
        upsertCount += 1;
      }
      if (hooks.indexFails) throw new Error('search provider unavailable');
      if (hooks.upsertFails && update.operation !== 'delete') throw new Error('search provider unavailable');
      if (update.operation === 'delete' && hooks.deleteFails) throw new Error('search provider unavailable');
      const run = beforeIndex ?? (update.operation === 'delete' ? undefined : hooks.beforeUpserts?.[upsertCount - 1]);
      beforeIndex = null;
      if (run) await outside(() => run(index));
      const partial = update.operation === 'delete' || upsertCount !== (hooks.partialUpsertAt ?? 1) ? null : partialUpsert;
      if (partial) {
        partialUpsert = null;
        const [stored] = update.records as Body[];
        indexed.push(stored);
        index.set(String(stored.id), stored);
        await outside(partial);
        throw new Error('bulk upsert failed for some items');
      }
      for (const record of update.records as Body[]) {
        if (update.operation === 'delete') {
          unindexed.push(String(record.id));
          index.delete(String(record.id));
        } else {
          indexed.push(record);
          index.set(String(record.id), record);
        }
      }
    } } }),
    logError: (message) => { logged.push(message); },
    getSyncServer: async () => {
      const executor = (await harness.services.getSyncServer()).executor;
      const wrapped: Executor = {
        schema: executor.schema,
        query: (payload, context) => executor.query(payload, context),
        mutate: (payload, context) => executor.mutate(payload, context),
        search: (payload, context) => executor.search(payload, context),
        transact: async <TResult>(payload: unknown, context?: SyncContext) => {
          const steps = (payload as { steps: Step[] }).steps;
          hooks.rewrite?.(steps);
          transacts.push(steps);
          const run = beforeWrite;
          beforeWrite = null;
          if (run) await outside(run);
          if (hooks.failsAsPostgres) return asPostgres(() => executor.transact<{ ok: boolean; results: unknown[] }>(payload, context)) as TResult;
          if (!hooks.stepwise) return executor.transact<TResult>(payload, context);
          const results: unknown[] = [];
          for (const step of steps) {
            try {
              const result = await executor.transact<{ ok: boolean; results: unknown[] }>({ steps: [step] }, context);
              results.push(...result.results);
              if (!result.ok) return { ok: false, results } as TResult;
            } catch (error) {
              results.push({ ok: false, errors: [{ code: 'INTERNAL', message: String(error) }] });
              return { ok: false, results } as TResult;
            }
          }
          return { ok: true, results } as TResult;
        }
      };
      return { executor: wrapped } as unknown as SyncServer;
    }
  };
  const send = (input: CaptureNoteInput, headers: Headers = memotronWrite) =>
    captureNote((write) => createRecordSet('memotron', services, new Request(`${base}/mcp/memotron`, {
      method: 'POST', headers
    }), write), input);
  return { send, transacts, lookups, indexed, unindexed, removalAttempts, logged, index, checks };
}

/**
 * Resolves once the clock has moved past the current millisecond, so a
 * retry starts after the rows it meets were created and its
 * in-transaction check does not take them for its own (`writtenSince`).
 */
async function nextMillisecond(): Promise<void> {
  const now = Date.now();
  while (Date.now() <= now) await new Promise<void>((resolve) => { setImmediate(resolve); });
}

/** The logged messages about the search index and the encryption setting it depends on. */
const indexLog = (logged: readonly string[]) => logged.filter((message) => /search index|encryption setting/.test(message));

/** A failed insert as the PostgreSQL sync adapter reports it: DataFn sees a failed query, not a duplicate. */
const postgresFailure = { ok: false, errors: [{ code: 'INTERNAL', message: 'Failed query: insert into "node"', path: '$' }] };

async function asPostgres(transact: () => Promise<{ ok: boolean; results: unknown[] }>): Promise<unknown> {
  try {
    const result = await transact();
    if (result.ok) return result;
    return { ok: false, results: result.results.map((step) => ((step as { ok?: boolean }).ok === false ? postgresFailure : step)) };
  } catch {
    return { ok: false, results: [postgresFailure] };
  }
}

/** An idempotency claim store in memory, so a finished key answers from its stored set. */
const claimStore = (claims = new Map<string, string>()): ConditionalKVStoreAdapter => createMapAtomicKv(claims);

/** `claimStore` whose claim updates fail, so a holder's settle or release never lands (a lost process or a store outage). */
const unsettledClaims = (claims: Map<string, string>) =>
  ({ ...claimStore(claims), compareAndSet: async () => { throw new Error('store unavailable'); } }) as unknown as ConditionalKVStoreAdapter;

/** `claimStore` reading each pending claim as one whose lease has run out. */
const lapsedClaims = (claims: Map<string, string>) => ({
  ...claimStore(claims),
  get: async (key: string) => {
    const raw = claims.get(key);
    return raw === undefined ? null : JSON.stringify({ ...JSON.parse(raw) as Body, leaseExpiresAt: 0 });
  }
}) as unknown as ConditionalKVStoreAdapter;

async function created(response: Response): Promise<Body[]> {
  expect(response.status, await response.clone().text()).toBe(201);
  return ((await response.json()) as { data: Body[] }).data;
}

async function problem(response: Response, status: number, code: string): Promise<void> {
  expect(response.status, await response.clone().text()).toBe(status);
  expect(await response.json()).toMatchObject({ code });
}

const text = '# Plan\nFirst step\n## Detail\n- More';

/** Gives each step a mutation id DataFn has no replay record for, as after its replay record expired. */
const lostReplay = (steps: Step[]) => steps.forEach((step) => { step.mutation.mutationId = `${String(step.mutation.mutationId)}-lost`; });

beforeAll(async () => {
  harness = createAccountTestHarness({ enableRateLimit: false });
  const signUp = await call('/auth/sign-up/password', { origin: base }, {
    email: 'record-set@example.test', password: generateCredential(), sessionMode: 'hybrid'
  });
  expect(signUp.status).toBe(200);
  actorId = ((await signUp.clone().json()) as { data: { session: { actorId: string } } }).data.session.actorId;
  const cookies = signUp.headers.getSetCookie().map((entry) => entry.split(';')[0]);
  const csrf = cookies.find((entry) => entry.startsWith('nucleus.csrf='))?.split('=')[1] ?? '';
  cookie = { cookie: cookies.join('; '), 'x-authfn-csrf': csrf, origin: base };
  const key = await call('/auth/api-keys', cookie, { name: 'record set', scopes: ['memotron:read', 'memotron:write'] });
  expect(key.status).toBe(201);
  memotronWrite = { authorization: `Bearer ${((await key.json()) as { data: { secret: string } }).data.secret}` };
});

describe('createRecordSet', () => {
  it('stores the note tree in one transact call and indexes every stored record', async () => {
    const { send, transacts, indexed } = servicesAround();
    const data = await created(await send({ text, title: 'Planning' }));
    const ids = data.map((row) => String(row.id));
    expect(transacts).toHaveLength(1);
    expect(transacts[0].map((step) => step.mutation.id)).toEqual(ids);
    // Every record holds the fields the app's capture builds, under the ids the write chose.
    const expected = buildNoteTree(text, 'Planning', ids);
    const stored = new Map((await storedNodes(ids)).map((row) => [row.id, row]));
    expected.forEach((record) => expect(stored.get(record.id)).toMatchObject(record));
    expect(indexed.map((row) => row.id)).toEqual(ids);
    expect(indexed.every((row) => row.__ns === resolveAccountUserNamespace(actorId))).toBe(true);
    expect(data[0]).toMatchObject({ contentType: 'NODULAR_MARKDOWN', label: 'Planning', text: '# Plan' });
  });

  it('stores nothing when the write fails after storing part of the set', async () => {
    let reads = 0;
    let last = '';
    const { send, transacts, indexed } = servicesAround({
      rewrite: (steps) => { last = steps[steps.length - 1].mutation.id; },
      // Every step has run in the transaction when its check reads the last block back and fails.
      transactionReads: (transaction) => ({
        ...transaction,
        read: async (resource, id, namespace) => {
          if (resource === 'node') reads += 1;
          if (id === last) throw new Error('readback failed');
          return transaction.read(resource, id, namespace);
        }
      })
    });
    await problem(await send({ text }), 500, 'internal');
    expect(reads).toBe(5);
    const ids = transacts[0].map((step) => step.mutation.id);
    expect(ids).toHaveLength(5);
    expect(await storedNodes(ids)).toEqual([]);
    expect(indexed).toEqual([]);
  });

  it('stores nothing when DataFn retries the set one step at a time', async () => {
    const { send, transacts, indexed, checks } = servicesAround({ failFirstTransaction: true });
    await problem(await send({ text }), 500, 'internal');
    // The retry ran the first step in a transaction of its own, which the check rolled back.
    expect(checks.count).toBe(1);
    expect(await storedNodes(transacts[0].map((step) => step.mutation.id))).toEqual([]);
    expect(indexed).toEqual([]);
  });

  it('answers 500 for a fresh keyed set DataFn retries one step at a time, and stores nothing', async () => {
    const { send, transacts, indexed } = servicesAround({ failFirstTransaction: true, idempotencyStore: claimStore() });
    await problem(await send({ text, idempotencyKey: `record-set-${randomUUID()}` }), 500, 'internal');
    expect(await storedNodes(transacts[0].map((step) => step.mutation.id))).toEqual([]);
    expect(indexed).toEqual([]);
  });

  it('frees the key of a keyed set its own transaction rolled back, so a retry writes it straight away', async () => {
    const claims = new Map<string, string>();
    const idempotencyKey = `record-set-${randomUUID()}`;
    const first = servicesAround({ failFirstTransaction: true, idempotencyStore: claimStore(claims) });
    await problem(await first.send({ text, idempotencyKey }), 500, 'internal');
    expect(await storedNodes(first.transacts[0].map((step) => step.mutation.id))).toEqual([]);
    expect([...claims.values()].map((value) => (JSON.parse(value) as { state: string }).state)).toEqual(['released']);
    const retry = servicesAround({ idempotencyStore: claimStore(claims) });
    const rows = await created(await retry.send({ text, idempotencyKey }));
    expect(rows).toHaveLength(5);
    expect(retry.transacts).toHaveLength(1);
  });

  it('frees the key of a keyed set that failed before reaching DataFn, so a retry writes it straight away', async () => {
    const claims = new Map<string, string>();
    const idempotencyKey = `record-set-${randomUUID()}`;
    const first = servicesAround({ encryptionReadFailsOnce: true, idempotencyStore: claimStore(claims) });
    await problem(await first.send({ text, idempotencyKey }), 500, 'internal');
    expect(first.transacts).toEqual([]);
    expect([...claims.values()].map((value) => (JSON.parse(value) as { state: string }).state)).toEqual(['released']);
    const retry = servicesAround({ idempotencyStore: claimStore(claims) });
    const response = await retry.send({ text, idempotencyKey });
    expect(response.headers.get('idempotent-replayed')).toBeNull();
    expect(await created(response)).toHaveLength(5);
    expect(retry.transacts).toHaveLength(1);
  });

  it('stores text whose default title or lines split a surrogate pair, with well-formed strings', async () => {
    const lone = String.fromCharCode(0xd83d);
    for (const input of [
      { text: `${'a'.repeat(99)}\u{1F600} rest\nNext` },
      { text: `Broken ${lone} line\n- item ${String.fromCharCode(0xde00)}`, title: `Title ${lone}` }
    ]) {
      const rows = await created(await servicesAround().send(input));
      const stored = await storedNodes(rows.map((row) => String(row.id)));
      // No surrogate is left once every pair is taken out.
      const wellFormed = (value: unknown) => !/[\uD800-\uDFFF]/.test(String(value ?? '').replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''));
      for (const row of rows) {
        expect([row.label, row.text, row.body].every(wellFormed), JSON.stringify(row)).toBe(true);
        expect(stored.find((entry) => entry.id === row.id)).toMatchObject({ label: row.label, text: row.text });
      }
      expect(rows[0].label).toBe(input.title?.replace(lone, '\uFFFD') ?? `${'a'.repeat(99)}\uFFFD`);
    }
  });

  it('stores no part of the set when DataFn retries it step by step and a later id holds another record', async () => {
    let block = '';
    const { send, transacts, indexed, checks } = servicesAround({
      failFirstTransaction: true,
      rewrite: (steps) => { block = steps[1].mutation.id; },
      // The block's id holds another record, as a block left from an earlier note with the same key would.
      transactionReads: (transaction) => ({
        ...transaction,
        read: async (resource, id, namespace) => (id === block
          ? { id, label: 'Taken', contentType: 'SIMPLE_TEXT', __ns: namespace }
          : transaction.read(resource, id, namespace))
      })
    });
    await problem(await send({ text: 'Only line' }), 500, 'internal');
    // The retry ran the root's step alone, and its check rolled it back.
    expect(checks.count).toBe(1);
    expect(await storedNodes(transacts[0].map((step) => step.mutation.id))).toEqual([]);
    expect(indexed).toEqual([]);
  });

  it('answers 500, not idempotency_conflict, when a fresh keyed set reads back altered in its transaction', async () => {
    let last = '';
    const claims = new Map<string, string>();
    const { send, transacts, indexed } = servicesAround({
      idempotencyStore: claimStore(claims),
      rewrite: (steps) => { last = steps[steps.length - 1].mutation.id; },
      transactionReads: (transaction) => ({
        ...transaction,
        read: async (resource, id, namespace) => {
          const row = await transaction.read(resource, id, namespace);
          return id === last && row !== null ? { ...row, label: 'Altered' } : row;
        }
      })
    });
    await problem(await send({ text, idempotencyKey: `record-set-${randomUUID()}` }), 500, 'internal');
    expect(await storedNodes(transacts[0].map((step) => step.mutation.id))).toEqual([]);
    expect(indexed).toEqual([]);
    expect([...claims.values()].map((value) => (JSON.parse(value) as { state: string }).state)).toEqual(['released']);
  });

  it('answers 500 and stores nothing when an unkeyed set reads back incomplete in its transaction', async () => {
    let last = '';
    const { send, transacts, indexed } = servicesAround({
      rewrite: (steps) => { last = steps[steps.length - 1].mutation.id; },
      transactionReads: (transaction) => ({
        ...transaction,
        read: async (resource, id, namespace) => (id === last ? null : transaction.read(resource, id, namespace))
      })
    });
    await problem(await send({ text }), 500, 'internal');
    expect(await storedNodes(transacts[0].map((step) => step.mutation.id))).toEqual([]);
    expect(indexed).toEqual([]);
  });

  it('replays a keyed set with a removed block as a finished key does, without restoring the block', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const claims = claimStore();
    const first = await created(await servicesAround({ idempotencyStore: claims }).send({ text, idempotencyKey }));
    const removed = String(first[2].id);
    await seed({ resource: 'node', operation: 'delete', id: removed });
    const remaining = first.filter((row) => row.id !== removed);
    // The key's claim is done: the set is read back, and its visible records indexed.
    const done = servicesAround({ idempotencyStore: claims });
    const finished = await done.send({ text, idempotencyKey });
    expect(finished.headers.get('idempotent-replayed')).toBe('true');
    expect(await created(finished)).toEqual(remaining);
    expect(done.transacts).toEqual([]);
    expect(done.indexed.map((row) => row.id)).toEqual(remaining.map((row) => row.id));
    // No claim, so the set is written again and DataFn replays every step.
    const { send, indexed } = servicesAround();
    const replayed = await send({ text, idempotencyKey });
    expect(replayed.headers.get('idempotent-replayed')).toBe('true');
    expect(await created(replayed)).toEqual(remaining);
    expect(await storedNodes([removed])).toEqual([]);
    // The DataFn-deduped retry indexes the records still visible, never the removed one.
    expect(indexed.map((row) => row.id)).toEqual(remaining.map((row) => row.id));
  });

  it('indexes every record when a keyed retry replays a first write whose indexing failed', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const first = servicesAround({ indexFails: true });
    const rows = await created(await first.send({ text, title: 'Planning', idempotencyKey }));
    expect(first.indexed).toEqual([]);
    // No claim remains, so the set is written again and DataFn replays every step.
    const retry = servicesAround();
    const replayed = await retry.send({ text, title: 'Planning', idempotencyKey });
    expect(replayed.headers.get('idempotent-replayed')).toBe('true');
    expect(await created(replayed)).toEqual(rows);
    expect(retry.transacts).toHaveLength(1);
    expect(retry.indexed.map((row) => row.id)).toEqual(rows.map((row) => row.id));
    expect(retry.indexed.every((row) => row.__ns === resolveAccountUserNamespace(actorId))).toBe(true);
    expect(retry.indexed.map((row) => row.label)).toEqual(rows.map((row) => row.label));
  });

  it('indexes every record when a finished key replays a first write whose indexing failed', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const claims = new Map<string, string>();
    const first = servicesAround({ idempotencyStore: claimStore(claims), indexFails: true });
    const rows = await created(await first.send({ text, idempotencyKey }));
    expect(first.indexed).toEqual([]);
    // The failed index update does not fail the write: the key is finished.
    expect([...claims.values()].map((value) => (JSON.parse(value) as { state: string }).state)).toEqual(['completed']);
    const retry = servicesAround({ idempotencyStore: claimStore(claims) });
    const replayed = await retry.send({ text, idempotencyKey });
    expect(replayed.headers.get('idempotent-replayed')).toBe('true');
    expect(await created(replayed)).toEqual(rows);
    expect(retry.transacts).toEqual([]);
    expect(retry.indexed.map((row) => row.id)).toEqual(rows.map((row) => row.id));
    expect(retry.indexed.every((row) => row.__ns === resolveAccountUserNamespace(actorId))).toBe(true);
    expect(retry.indexed.map((row) => row.label)).toEqual(rows.map((row) => row.label));
  });

  it('indexes every record when a keyed retry meets the ids of a first write whose indexing failed', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const first = servicesAround({ indexFails: true });
    const rows = await created(await first.send({ text, idempotencyKey }));
    expect(first.indexed).toEqual([]);
    // Neither the key's claim nor DataFn's replay records remain: the write meets its stored ids.
    const retry = servicesAround({ rewrite: lostReplay });
    const replayed = await retry.send({ text, idempotencyKey });
    expect(replayed.headers.get('idempotent-replayed')).toBe('true');
    expect(await created(replayed)).toEqual(rows);
    expect(retry.indexed.map((row) => row.id)).toEqual(rows.map((row) => row.id));
    expect(retry.indexed.every((row) => row.__ns === resolveAccountUserNamespace(actorId))).toBe(true);
  });

  /**
   * Sends the same key and text twice after `remove` changes the first set:
   * once with the key's claim done (the set is read back) and once with no
   * claim (the set is written again and DataFn replays every step). Both
   * answers must be the same, and neither restores a removed record.
   */
  async function replayAfter(remove: (first: Body[]) => Promise<void>) {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const claims = claimStore();
    const first = await created(await servicesAround({ idempotencyStore: claims }).send({ text, idempotencyKey }));
    await remove(first);
    const done = servicesAround({ idempotencyStore: claims });
    const finished = await done.send({ text, idempotencyKey });
    const claimed = new Map<string, string>();
    const unclaimed = servicesAround({ idempotencyStore: claimStore(claimed) });
    const replayed = await unclaimed.send({ text, idempotencyKey });
    const states = [...claimed.values()].map((value) => (JSON.parse(value) as { state: string }).state);
    return { first, finished, done, replayed, unclaimed, states };
  }

  it('replays a keyed set with a trashed block the same way with and without a finished key', async () => {
    const { first, finished, done, replayed, unclaimed, states } = await replayAfter((rows) =>
      seed({ resource: 'node', operation: 'trash', id: String(rows[2].id) }));
    const remaining = first.filter((row) => row.id !== first[2].id);
    expect(await created(finished)).toEqual(remaining);
    expect(replayed.headers.get('idempotent-replayed')).toBe('true');
    expect(await created(replayed)).toEqual(remaining);
    expect((await storedNodes([String(first[2].id)]))[0]).toMatchObject({ trashedAt: expect.any(Number) });
    // Both replays index the visible records; the trashed block stays out.
    expect(done.indexed.map((row) => row.id)).toEqual(remaining.map((row) => row.id));
    expect(unclaimed.indexed.map((row) => row.id)).toEqual(remaining.map((row) => row.id));
    // The replay answered 201, so it finished the key.
    expect(states).toEqual(['completed']);
  });

  it('answers a keyed set whose root was trashed with idempotency_conflict with and without a finished key', async () => {
    const { first, finished, done, replayed, unclaimed, states } = await replayAfter((rows) =>
      seed({ resource: 'node', operation: 'trash', id: String(rows[0].id) }));
    await problem(finished, 409, 'idempotency_conflict');
    await problem(replayed, 409, 'idempotency_conflict');
    // An error answer leaves the key unfinished: its claim was released.
    expect(states).toEqual(['released']);
    expect((await storedNodes([String(first[0].id)]))[0]).toMatchObject({ trashedAt: expect.any(Number) });
    expect(done.indexed).toEqual([]);
    expect(unclaimed.indexed).toEqual([]);
  });

  it('answers a keyed set with every record removed with idempotency_conflict with and without a finished key', async () => {
    const { first, finished, done, replayed, unclaimed, states } = await replayAfter((rows) =>
      // Blocks before the root, which a SQL database's parent reference requires.
      seed(...[...rows].reverse().map((row) => ({ resource: 'node', operation: 'delete', id: String(row.id) }))));
    await problem(finished, 409, 'idempotency_conflict');
    await problem(replayed, 409, 'idempotency_conflict');
    expect(states).toEqual(['released']);
    expect(await storedNodes(first.map((row) => String(row.id)))).toEqual([]);
    expect(done.indexed).toEqual([]);
    expect(unclaimed.indexed).toEqual([]);
  });

  it('restores no removed root when DataFn retries a keyed set step by step, answering as the one-transaction write does', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const first = await created(await servicesAround().send({ text, idempotencyKey }));
    const root = String(first[0].id);
    const blocks = first.slice(1).map((row) => String(row.id));
    // The blocks move under another node first, as a SQL database's parent reference requires.
    const holder = `node:${randomUUID()}`;
    await seed({ resource: 'node', operation: 'insert', id: holder, record: { label: 'Holder', contentType: 'SIMPLE_TEXT' } },
      ...blocks.map((id) => ({ resource: 'node', operation: 'merge', id, record: { parent: holder } })),
      { resource: 'node', operation: 'delete', id: root });
    expect(await storedNodes([root])).toEqual([]);
    expect(await storedNodes(blocks)).toHaveLength(blocks.length);
    // Neither the key's claim nor DataFn's replay records remain.
    await problem(await servicesAround({ rewrite: lostReplay }).send({ text, idempotencyKey }), 409, 'idempotency_conflict');
    const stepwise = servicesAround({ rewrite: lostReplay, stepwise: true });
    await problem(await stepwise.send({ text, idempotencyKey }), 409, 'idempotency_conflict');
    // The retry stored the root alone, and its check rolled it back: the blocks are an earlier write's.
    expect(stepwise.checks.count).toBe(1);
    expect(await storedNodes([root])).toEqual([]);
    expect(await storedNodes(blocks)).toHaveLength(blocks.length);
    expect(stepwise.indexed).toEqual([]);
  });

  it('restores no removed block when DataFn retries a keyed set step by step, answering as a finished key does', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const claims = claimStore();
    const first = await created(await servicesAround({ idempotencyStore: claims }).send({ text, idempotencyKey }));
    const removed = String(first[2].id);
    await seed({ resource: 'node', operation: 'delete', id: removed });
    const finished = await created(await servicesAround({ idempotencyStore: claims }).send({ text, idempotencyKey }));
    expect(finished).toEqual(first.filter((row) => row.id !== removed));
    const stepwise = servicesAround({ rewrite: lostReplay, stepwise: true });
    const replayed = await stepwise.send({ text, idempotencyKey });
    expect(replayed.headers.get('idempotent-replayed')).toBe('true');
    expect(await created(replayed)).toEqual(finished);
    expect(await storedNodes([removed])).toEqual([]);
    // The id-conflict replay indexes the visible records, never the removed block.
    expect(stepwise.indexed.map((row) => row.id)).toEqual(finished.map((row) => row.id));
  });

  /** The three ways a keyed retry replays a stored set, each answering 201 replayed. */
  const replayPaths = {
    /** The key's claim is done: the set is read back. */
    'a finished key': () => {
      const claims = new Map<string, string>();
      return { first: () => ({ idempotencyStore: claimStore(claims) }), retry: () => ({ idempotencyStore: claimStore(claims) }) };
    },
    /** No claim remains: the set is written again and DataFn replays every step. */
    'a DataFn-deduped retry': () => ({ first: () => ({}), retry: () => ({}) }),
    /** Neither the claim nor DataFn's replay records remain: the write meets its stored ids. */
    'an id conflict': () => ({ first: () => ({}), retry: () => ({ rewrite: lostReplay }) })
  };

  describe.each(Object.keys(replayPaths) as (keyof typeof replayPaths)[])('a replay through %s', (path) => {
    async function capture(retryHooks: Parameters<typeof servicesAround>[0] = {}) {
      const idempotencyKey = `record-set-${randomUUID()}`;
      const hooks = replayPaths[path]();
      const first = await created(await servicesAround(hooks.first()).send({ text, idempotencyKey }));
      await nextMillisecond();
      const again = async (extra: Parameters<typeof servicesAround>[0] = {}) => {
        const services = servicesAround({ ...hooks.retry(), ...retryHooks, ...extra });
        return { services, response: await services.send({ text, idempotencyKey }) };
      };
      return {
        first,
        again,
        retry: async (extra: Parameters<typeof servicesAround>[0] = {}) => {
          const { services, response } = await again(extra);
          expect(response.headers.get('idempotent-replayed')).toBe('true');
          return { services, rows: await created(response) };
        }
      };
    }

    it.each([
      ['trashed', (id: string, index: Map<string, Body>) => seed({ resource: 'node', operation: 'trash', id })
        // DataFn indexes a trashed record as stored.
        .then(() => { index.set(id, { ...index.get(id), id, trashedAt: Date.now() }); })],
      ['deleted', (id: string, index: Map<string, Body>) => seed({ resource: 'node', operation: 'delete', id })
        .then(() => { index.delete(id); })]
    ])('leaves no search document for a block %s between its read and its index update', async (_, remove) => {
      const { first, retry } = await capture();
      const block = String(first[2].id);
      const { services, rows } = await retry({ beforeIndex: (index) => remove(block, index) });
      // The replay read the block before it went: the answer holds it.
      expect(rows).toEqual(first);
      expect(services.index.has(block)).toBe(false);
      expect([...services.index.keys()]).toEqual(first.filter((row) => row.id !== block).map((row) => row.id));
      expect(services.unindexed).toEqual([block]);
    });

    it('indexes the newer text of a block edited between its read and its index update', async () => {
      const { first, retry } = await capture();
      const block = String(first[2].id);
      const { services, rows } = await retry({
        beforeIndex: async (index) => {
          await seed({ resource: 'node', operation: 'merge', id: block, record: { label: 'Edited step', text: 'Edited step' } });
          index.set(block, { ...index.get(block), id: block, label: 'Edited step', text: 'Edited step' });
        }
      });
      expect(rows).toEqual(first);
      expect(services.index.get(block)).toMatchObject({ label: 'Edited step', text: 'Edited step', __ns: resolveAccountUserNamespace(actorId) });
      expect(services.index.size).toBe(first.length);
    });

    it('removes the documents it sent when encryption turns on between its read and its index update', async () => {
      const { first, retry } = await capture();
      try {
        const { services, rows } = await retry({ beforeIndex: () => seed(encryption(true)) });
        expect(rows).toEqual(first);
        expect(services.index.size).toBe(0);
        expect([...services.unindexed].sort()).toEqual(first.map((row) => String(row.id)).sort());
      } finally {
        await seed(encryption(false));
      }
    });

    it('removes every document of a partly failed upsert when encryption turns on during it', async () => {
      const { first, retry } = await capture();
      try {
        const { services, rows } = await retry({ partialUpsert: () => seed(encryption(true)) });
        expect(rows).toEqual(first);
        expect(services.index.size).toBe(0);
        expect([...services.removalAttempts].sort()).toEqual(first.map((row) => String(row.id)).sort());
        expect(indexLog(services.logged)).toEqual(['v1 API search index update failed; the write stands']);
      } finally {
        await seed(encryption(false));
      }
    });

    it('removes the documents of earlier passes when encryption turns on during a later upsert', async () => {
      const { first, retry } = await capture();
      const block = String(first[2].id);
      try {
        const { services, rows } = await retry({
          // An edit makes the second pass send the block alone; encryption turns on during that upsert.
          beforeIndex: async (index) => {
            await seed({ resource: 'node', operation: 'merge', id: block, record: { label: 'Edited step', text: 'Edited step' } });
            index.set(block, { ...index.get(block), id: block, label: 'Edited step', text: 'Edited step' });
          },
          partialUpsert: () => seed(encryption(true)),
          partialUpsertAt: 2
        });
        expect(rows).toEqual(first);
        expect(services.index.size).toBe(0);
        expect(new Set(services.removalAttempts)).toEqual(new Set(first.map((row) => String(row.id))));
      } finally {
        await seed(encryption(false));
      }
    });

    it('removes a document of an earlier pass whose removal is pending when encryption turns on during a later upsert', async () => {
      const { first, retry } = await capture();
      const edited = String(first[2].id);
      const trashed = String(first[3].id);
      try {
        const { services, rows } = await retry({
          // The first pass indexes a block trashed in its window; the second queues its removal and upserts an edited block.
          beforeIndex: async (index) => {
            await seed({ resource: 'node', operation: 'trash', id: trashed });
            index.set(trashed, { ...index.get(trashed), id: trashed, trashedAt: Date.now() });
            await seed({ resource: 'node', operation: 'merge', id: edited, record: { label: 'Edited step', text: 'Edited step' } });
            index.set(edited, { ...index.get(edited), id: edited, label: 'Edited step', text: 'Edited step' });
          },
          partialUpsert: () => seed(encryption(true)),
          partialUpsertAt: 2
        });
        expect(rows).toEqual(first);
        expect(services.index.size).toBe(0);
      } finally {
        await seed(encryption(false));
      }
    });

    it('removes the documents it sent when the encryption setting cannot be read after its upsert', async () => {
      const { first, retry } = await capture();
      const { services, rows } = await retry({ encryptionReadFails: true });
      expect(rows).toEqual(first);
      expect(services.index.size).toBe(0);
      expect([...services.removalAttempts].sort()).toEqual(first.map((row) => String(row.id)).sort());
      expect(indexLog(services.logged)).toEqual(['v1 API encryption setting read failed; the replayed documents no newer write replaced are removed']);
    });

    it('keeps the document of a row edited during its upsert when the encryption setting cannot be read after it', async () => {
      const { first, retry } = await capture();
      const root = String(first[0].id);
      const index = new Map<string, Body>();
      const { services, rows } = await retry({
        index,
        encryptionReadFails: true,
        partialUpsert: async () => {
          await seed({ resource: 'node', operation: 'merge', id: root, record: { label: 'Edited plan' } });
          index.set(root, { ...index.get(root), id: root, label: 'Edited plan' });
        }
      });
      expect(rows).toEqual(first);
      expect(index.get(root)).toMatchObject({ label: 'Edited plan' });
      expect(new Set(services.removalAttempts)).toEqual(new Set(first.slice(1).map((row) => String(row.id))));
      expect(indexLog(services.logged)).toEqual([
        'v1 API search index update failed; the write stands',
        'v1 API encryption setting read failed; the replayed documents no newer write replaced are removed'
      ]);
    });

    it('removes nothing and logs both failures when neither the setting nor the set can be read after its upsert', async () => {
      const { first, retry } = await capture();
      const { services, rows } = await retry({ encryptionReadFails: true, storedReadFails: true });
      expect(rows).toEqual(first);
      expect(services.removalAttempts).toEqual([]);
      expect(services.index.size).toBe(first.length);
      expect(indexLog(services.logged)).toEqual([
        'v1 API encryption setting read failed; the replayed documents no newer write replaced are removed',
        'v1 API search index cleanup read failed; replayed documents may remain'
      ]);
    });

    it('removes the documents a failed cleanup left when the key is sent again with encryption on', async () => {
      const { first, retry, again } = await capture();
      const index = new Map<string, Body>();
      try {
        await retry({ index, partialUpsert: () => seed(encryption(true)), deleteFails: true });
        expect(index.size).toBeGreaterThan(0);
        const { services, response } = await again({ index });
        if (path === 'a finished key') expect(await created(response)).toEqual(first);
        else await problem(response, 409, 'end_to_end_encrypted');
        expect(index.size).toBe(0);
        expect(services.indexed).toEqual([]);
      } finally {
        await seed(encryption(false));
      }
    });

    it('removes the unedited documents of the set and keeps a block the app edited once the key is sent again with encryption on', async () => {
      const { first, again } = await capture();
      const block = String(first[2].id);
      const index = new Map<string, Body>(first.map((row) => [String(row.id), row]));
      await seed(encryption(true));
      try {
        await seed({ resource: 'node', operation: 'merge', id: block, record: { label: 'Encrypted step', text: 'Encrypted step' } });
        index.set(block, { id: block, label: 'Encrypted step', text: 'Encrypted step' });
        const { services, response } = await again({ index });
        if (path === 'a finished key') expect((await created(response)).map((row) => row.id)).toEqual(first.map((row) => row.id));
        else await problem(response, 409, 'end_to_end_encrypted');
        expect([...index.keys()]).toEqual([block]);
        expect(index.get(block)).toMatchObject({ label: 'Encrypted step' });
        expect(services.indexed).toEqual([]);
      } finally {
        await seed(encryption(false));
      }
    });

    it('ends with the index equal to the stored rows when a row changes during every pass, logging the ids it could not confirm', async () => {
      const { first, retry } = await capture();
      const [edited, trashed, deleted] = [first[2], first[3], first[4]].map((row) => String(row.id));
      const edit = async (index: Map<string, Body>, label: string) => {
        await seed({ resource: 'node', operation: 'merge', id: edited, record: { label, text: label } });
        index.set(edited, { ...index.get(edited), id: edited, label, text: label });
      };
      const { services, rows } = await retry({
        beforeUpserts: [
          async (index) => {
            await edit(index, 'Edit 1');
            await seed({ resource: 'node', operation: 'delete', id: deleted });
            index.delete(deleted);
          },
          async (index) => {
            await edit(index, 'Edit 2');
            await seed({ resource: 'node', operation: 'trash', id: trashed });
            index.set(trashed, { ...index.get(trashed), id: trashed, trashedAt: Date.now() });
          },
          (index) => edit(index, 'Edit 3')
        ]
      });
      expect(rows).toEqual(first);
      expect(new Set(services.index.keys())).toEqual(new Set(first.map((row) => String(row.id)).filter((id) => id !== trashed && id !== deleted)));
      expect(services.index.get(edited)).toMatchObject({ label: 'Edit 3', text: 'Edit 3' });
      expect(indexLog(services.logged)).toEqual([`v1 API search index may be stale for ${edited} after the replay pass limit`]);
    });

    it('logs a failed removal of the documents it sent and still answers the replay', async () => {
      const { first, retry } = await capture();
      try {
        const { services, rows } = await retry({ partialUpsert: () => seed(encryption(true)), deleteFails: true });
        expect(rows).toEqual(first);
        expect([...services.removalAttempts].sort()).toEqual(first.map((row) => String(row.id)).sort());
        expect(indexLog(services.logged)).toEqual([
          'v1 API search index update failed; the write stands',
          'v1 API search index cleanup failed; replayed documents may remain'
        ]);
      } finally {
        await seed(encryption(false));
      }
    });

    it('logs a failed upsert and removes nothing while encryption stays off', async () => {
      const { first, retry } = await capture();
      const { services, rows } = await retry({ indexFails: true });
      expect(rows).toEqual(first);
      expect(services.removalAttempts).toEqual([]);
      expect(indexLog(services.logged)).toEqual(['v1 API search index update failed; the write stands']);
    });

    it.each([
      ['removes', { upsertFails: true }, ['v1 API search index update failed; the write stands']],
      ['logs a failed removal of', { indexFails: true }, ['v1 API search index update failed; the write stands', 'v1 API search index update failed; the write stands']]
    ] as const)('%s the documents of a trashed and a deleted block when the upsert of an edited record fails while encryption stays off', async (_, failure, logs) => {
      const { first, retry } = await capture();
      const [edited, trashed, deleted] = [first[2], first[3], first[4]].map((row) => String(row.id));
      const index = new Map<string, Body>(first.map((row) => [String(row.id), row]));
      await seed({ resource: 'node', operation: 'merge', id: edited, record: { label: 'Edited step', text: 'Edited step' } });
      await seed({ resource: 'node', operation: 'trash', id: trashed });
      index.set(trashed, { ...index.get(trashed), id: trashed, trashedAt: Date.now() });
      await seed({ resource: 'node', operation: 'delete', id: deleted });
      const { services } = await retry({ index, ...failure });
      expect([...services.removalAttempts].sort()).toEqual([trashed, deleted].sort());
      if ('upsertFails' in failure) {
        expect(index.has(trashed)).toBe(false);
        expect(index.has(deleted)).toBe(false);
      }
      expect(index.get(edited)).not.toMatchObject({ label: 'Edited step' });
      expect(indexLog(services.logged)).toEqual(logs);
    });

    it.each([
      ['restored', 'trash', (id: string, index: Map<string, Body>) => seed({ resource: 'node', operation: 'restore', id })
        .then(() => { index.set(id, { ...index.get(id), id, trashedAt: null }); })],
      ['re-created', 'delete', (id: string, index: Map<string, Body>) => seed({ resource: 'node', operation: 'insert', id, record: { label: 'Recreated', contentType: 'SIMPLE_TEXT' } })
        .then(() => { index.set(id, { id, label: 'Recreated' }); })]
    ] as const)('keeps the document of a block %s during a failed upsert while encryption stays off', async (_, operation, bringBack) => {
      const { first, retry } = await capture();
      const [edited, removed] = [first[2], first[3]].map((row) => String(row.id));
      const index = new Map<string, Body>(first.map((row) => [String(row.id), row]));
      await seed({ resource: 'node', operation: 'merge', id: edited, record: { label: 'Edited step', text: 'Edited step' } });
      await seed({ resource: 'node', operation, id: removed });
      if (operation === 'trash') index.set(removed, { ...index.get(removed), id: removed, trashedAt: Date.now() });
      else index.delete(removed);
      const { services } = await retry({ index, partialUpsert: () => bringBack(removed, index) });
      expect(services.removalAttempts).toEqual([]);
      expect(index.get(removed)).toBeDefined();
      expect(index.get(removed)?.trashedAt ?? null).toBeNull();
      expect(indexLog(services.logged)).toEqual(['v1 API search index update failed; the write stands']);
    });

    it('removes nothing and logs both failures when the removals cannot be read again after a failed upsert', async () => {
      const { first, retry } = await capture();
      const [edited, trashed] = [first[2], first[3]].map((row) => String(row.id));
      const index = new Map<string, Body>(first.map((row) => [String(row.id), row]));
      await seed({ resource: 'node', operation: 'merge', id: edited, record: { label: 'Edited step', text: 'Edited step' } });
      await seed({ resource: 'node', operation: 'trash', id: trashed });
      const { services } = await retry({ index, upsertFails: true, storedReadFails: true });
      expect(services.removalAttempts).toEqual([]);
      expect(index.has(trashed)).toBe(true);
      expect(indexLog(services.logged)).toEqual([
        'v1 API search index update failed; the write stands',
        'v1 API search index removal read failed; nothing is removed'
      ]);
    });

    it('indexes the stored parent of a block moved since the capture', async () => {
      const { first, retry } = await capture();
      // The capture puts the list item under the root; it moves under the first heading.
      const heading = String(first[1].id);
      const block = String(first[4].id);
      await seed({ resource: 'node', operation: 'merge', id: block, record: { parent: heading } });
      const { services } = await retry();
      expect(services.index.get(block)).toMatchObject({ parent: heading });
      expect(services.index.get(String(first[2].id))).toMatchObject({ parent: String(first[0].id) });
    });
  });

  it('answers a finished key as before, indexes nothing and removes the set\'s documents once the account turns encryption on', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const claims = new Map<string, string>();
    const first = await created(await servicesAround({ idempotencyStore: claimStore(claims) }).send({ text, idempotencyKey }));
    await seed(encryption(true));
    try {
      const retry = servicesAround({ idempotencyStore: claimStore(claims) });
      const replayed = await retry.send({ text, idempotencyKey });
      expect(replayed.headers.get('idempotent-replayed')).toBe('true');
      expect(await created(replayed)).toEqual(first);
      expect(retry.indexed).toEqual([]);
      expect([...retry.unindexed].sort()).toEqual(first.map((row) => String(row.id)).sort());
    } finally {
      await seed(encryption(false));
    }
  });

  it('changes no search document when a fresh key or the key with another body is refused for encryption', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    await created(await servicesAround().send({ text, idempotencyKey }));
    await seed(encryption(true));
    try {
      for (const input of [{ text: 'Other text', idempotencyKey }, { text, idempotencyKey: `record-set-${randomUUID()}` }]) {
        const services = servicesAround();
        await problem(await services.send(input), 409, 'end_to_end_encrypted');
        expect(services.removalAttempts).toEqual([]);
        expect(services.indexed).toEqual([]);
      }
    } finally {
      await seed(encryption(false));
    }
  });

  it('refuses the write inside its transaction when encryption turns on after the route check', async () => {
    const { send, transacts, indexed } = servicesAround({ beforeWrite: () => seed(encryption(true)) });
    try {
      await problem(await send({ text }), 409, 'end_to_end_encrypted');
    } finally {
      await seed(encryption(false));
    }
    expect(await storedNodes(transacts[0].map((step) => step.mutation.id))).toEqual([]);
    expect(indexed).toEqual([]);
  });

  it('replays a keyed set by its ids when DataFn no longer holds its replay record, and only for the same text', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const first = await created(await servicesAround().send({ text, idempotencyKey }));
    // A retry DataFn still recognises is deduped.
    const deduped = await servicesAround().send({ text, idempotencyKey });
    expect(deduped.headers.get('idempotent-replayed')).toBe('true');
    expect(await created(deduped)).toEqual(first);
    // One it no longer recognises meets the stored ids, which hold this text's tree.
    const replayed = await servicesAround({ rewrite: lostReplay }).send({ text, idempotencyKey });
    expect(replayed.headers.get('idempotent-replayed')).toBe('true');
    expect(await created(replayed)).toEqual(first);
    await problem(await servicesAround({ rewrite: lostReplay }).send({ text: `${text}\nchanged`, idempotencyKey }), 422,
      'idempotency_key_reused');
    expect((await storedNodes(first.map((row) => String(row.id)))).map((row) => row.id).sort())
      .toEqual(first.map((row) => row.id).sort());
  });

  /** A keyed capture with no claim store, then a retry with the same key and `retryInput`. */
  async function retryWithoutClaim(first: CaptureNoteInput, retryInput: CaptureNoteInput,
    hooks: Parameters<typeof servicesAround>[0] = {}) {
    const rows = await created(await servicesAround().send(first));
    const claims = new Map<string, string>();
    const retry = servicesAround({ idempotencyStore: claimStore(claims), ...hooks });
    const response = await retry.send(retryInput);
    return { rows, retry, response, claims };
  }

  it.each([
    ['DataFn holds its replay records', {}],
    ['DataFn holds no replay record', { rewrite: lostReplay }],
    ['a failed insert reads as PostgreSQL reports it', { rewrite: lostReplay, failsAsPostgres: true }]
  ])('refuses the key with another body that builds the same records when %s', async (_, hooks) => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const { rows, retry, response, claims } = await retryWithoutClaim({ text: 'Plain line', idempotencyKey },
      { text: 'Plain line', title: 'Plain line', idempotencyKey }, hooks);
    await problem(response, 422, 'idempotency_key_reused');
    // The refused write released its claim, so the key binds no body.
    expect([...claims.values()].map((value) => (JSON.parse(value) as { state: string }).state)).toEqual(['released']);
    // The stored root shows another body's blocks, so nothing is written.
    expect(retry.transacts).toEqual([]);
    expect(await storedNodes(rows.map((row) => String(row.id)))).toHaveLength(rows.length);
    expect(retry.indexed).toEqual([]);
    expect(retry.unindexed).toEqual([]);
  });

  it.each([
    ['DataFn reports the clash as a conflict', {}],
    ['DataFn reports the clash as PostgreSQL does', { failsAsPostgres: true }]
  ])('refuses the key when another body stores its set while this write is on its way and %s', async (_, hooks) => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    let other: Body[] = [];
    const claims = new Map<string, string>();
    const retry = servicesAround({
      idempotencyStore: claimStore(claims),
      ...hooks,
      beforeWrite: async () => {
        other = await created(await servicesAround().send({ text: 'Plain line', idempotencyKey }));
      }
    });
    await problem(await retry.send({ text: 'Plain line', title: 'Plain line', idempotencyKey }), 422, 'idempotency_key_reused');
    expect(retry.transacts).toHaveLength(1);
    expect(other).toHaveLength(2);
    expect(await storedNodes(other.map((row) => String(row.id)))).toHaveLength(2);
    expect(await storedNodes(retry.transacts[0].slice(1).map((step) => step.mutation.id))).toEqual([]);
    expect(retry.indexed).toEqual([]);
  });

  it.each([
    ['trashed', (id: string) => seed({ resource: 'node', operation: 'trash', id })],
    ['deleted', (id: string) => seed({ resource: 'node', operation: 'delete', id })]
  ])('refuses the key with another body when the only block that differs was %s', async (_, remove) => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const first = await created(await servicesAround().send({ text: 'Plain line\nDropped line', idempotencyKey }));
    await remove(String(first[2].id));
    for (const hooks of [{}, { rewrite: lostReplay }]) {
      await problem(await servicesAround(hooks).send({ text: 'Plain line\nOther line', idempotencyKey }), 422,
        'idempotency_key_reused');
    }
  });

  it('replays the same one-line body whose only block was deleted on every path, from the root alone', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const first = await created(await servicesAround().send({ text: 'Plain line', idempotencyKey }));
    await seed({ resource: 'node', operation: 'delete', id: String(first[1].id) });
    for (const hooks of [{}, { rewrite: lostReplay }, { rewrite: lostReplay, failsAsPostgres: true }]) {
      const response = await servicesAround(hooks).send({ text: 'Plain line', idempotencyKey });
      expect(response.headers.get('idempotent-replayed')).toBe('true');
      expect(await created(response)).toEqual([first[0]]);
    }
    expect(await storedNodes([String(first[1].id)])).toEqual([]);
  });

  it('refuses the key with another body once the root is gone and the first body\'s blocks remain', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const first = await created(await servicesAround().send({ text: 'Plain line', idempotencyKey }));
    const holder = `node:${randomUUID()}`;
    await seed({ resource: 'node', operation: 'insert', id: holder, record: { label: 'Holder', contentType: 'SIMPLE_TEXT' } },
      { resource: 'node', operation: 'merge', id: String(first[1].id), record: { parent: holder } },
      { resource: 'node', operation: 'delete', id: String(first[0].id) });
    for (const hooks of [{}, { rewrite: lostReplay }]) {
      const retry = servicesAround(hooks);
      await problem(await retry.send({ text: 'Other line', idempotencyKey }), 422, 'idempotency_key_reused');
      expect(retry.transacts).toEqual([]);
    }
    expect(await storedNodes([String(first[0].id)])).toEqual([]);
  });

  it('replays the same body after an edit with the edited record on every path', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const claims = new Map<string, string>();
    const first = await created(await servicesAround({ idempotencyStore: claimStore(claims) }).send({ text, idempotencyKey }));
    const block = String(first[2].id);
    await seed({ resource: 'node', operation: 'merge', id: block, record: { label: 'Edited step', text: 'Edited step' } });
    const answers: Body[][] = [];
    for (const hooks of [{ idempotencyStore: claimStore(claims) }, {}, { rewrite: lostReplay },
      { rewrite: lostReplay, failsAsPostgres: true }]) {
      const response = await servicesAround(hooks).send({ text, idempotencyKey });
      expect(response.headers.get('idempotent-replayed')).toBe('true');
      answers.push(await created(response));
    }
    expect(answers[0].find((row) => row.id === block)).toMatchObject({ label: 'Edited step', text: 'Edited step' });
    answers.slice(1).forEach((answer) => expect(answer).toEqual(answers[0]));
  });

  it('answers a finished claim for another body with idempotency_key_reused before writing', async () => {
    const idempotencyKey = `record-set-${randomUUID()}`;
    const claims = new Map<string, string>();
    await created(await servicesAround({ idempotencyStore: claimStore(claims) }).send({ text: 'Plain line', idempotencyKey }));
    const retry = servicesAround({ idempotencyStore: claimStore(claims) });
    await problem(await retry.send({ text: 'Plain line', title: 'Plain line', idempotencyKey }), 422, 'idempotency_key_reused');
    expect(retry.transacts).toEqual([]);
  });

  it('keeps an unrelated failed write of a fresh key on the error path', async () => {
    const { send, transacts, indexed } = servicesAround({ failsAsPostgres: true, rewrite: (steps) => { steps[1].mutation.resource = 'unknown'; } });
    await problem(await send({ text, idempotencyKey: `record-set-${randomUUID()}` }), 500, 'internal');
    expect(await storedNodes(transacts[0].map((step) => step.mutation.id))).toEqual([]);
    expect(indexed).toEqual([]);
  });

  it('asks a key still being written to retry without writing', async () => {
    const fingerprint = createHash('sha256').update(JSON.stringify({ text })).digest('hex');
    // A claim the pre-ApiFn protocol wrote, still pending when this request arrives.
    const store = {
      get: async () => JSON.stringify({ fingerprint, state: 'pending', owner: 'other' })
    } as unknown as ConditionalKVStoreAdapter;
    const { send, transacts } = servicesAround({ idempotencyStore: store });
    const response = await send({ text, idempotencyKey: 'record-set-in-progress' });
    await problem(response, 409, 'idempotency_in_progress');
    expect(response.headers.get('retry-after')).toBe('1');
    expect(transacts).toEqual([]);
  });

  it('asks a request overlapping a set still being written under its ApiFn claim to retry without writing', async () => {
    const claims = new Map<string, string>();
    const idempotencyKey = `record-set-${randomUUID()}`;
    let overlapping: { response: Response; transacts: unknown[] } | undefined;
    const first = servicesAround({
      idempotencyStore: claimStore(claims),
      beforeWrite: async () => {
        const other = servicesAround({ idempotencyStore: claimStore(claims) });
        overlapping = { response: await other.send({ text, idempotencyKey }), transacts: other.transacts };
      }
    });
    expect(await created(await first.send({ text, idempotencyKey }))).toHaveLength(5);
    if (!overlapping) throw new Error('The overlapping request never ran.');
    await problem(overlapping.response, 409, 'idempotency_in_progress');
    expect(overlapping.response.headers.get('retry-after')).toBe('1');
    expect(overlapping.transacts).toEqual([]);
  });

  it('answers a lapsed key whose holder committed this body\'s set 409 with Retry-After, without reading or replaying the set or writing', async () => {
    const claims = new Map<string, string>();
    const idempotencyKey = `record-set-${randomUUID()}`;
    // The holder commits, then its settle never lands.
    const first = servicesAround({ idempotencyStore: unsettledClaims(claims) });
    const rows = await created(await first.send({ text, idempotencyKey }));
    expect([...claims.values()].map((value) => (JSON.parse(value) as { state: string }).state)).toEqual(['pending']);
    const retry = servicesAround({ idempotencyStore: lapsedClaims(claims) });
    const response = await retry.send({ text, idempotencyKey });
    // Only TIDY-687's receipts can show the stored set is this body's, so it never answers as a replay.
    await problem(response, 409, 'idempotency_in_progress');
    expect(response.headers.get('idempotent-replayed')).toBeNull();
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(80_000);
    expect(retry.lookups).toEqual([]);
    expect(retry.transacts).toEqual([]);
    expect(await storedNodes(rows.map((row) => String(row.id)))).toHaveLength(rows.length);
  });

  it('answers a lapsed key with no stored set 409 with Retry-After and never writes it', async () => {
    const claims = new Map<string, string>();
    const idempotencyKey = `record-set-${randomUUID()}`;
    // The holder's transaction rolls back, and its release never lands (a lost process or a store outage).
    const first = servicesAround({ failFirstTransaction: true, idempotencyStore: unsettledClaims(claims) });
    await problem(await first.send({ text, idempotencyKey }), 500, 'internal');
    expect([...claims.values()].map((value) => (JSON.parse(value) as { state: string }).state)).toEqual(['pending']);
    const retry = servicesAround({ idempotencyStore: lapsedClaims(claims) });
    const response = await retry.send({ text, idempotencyKey });
    await problem(response, 409, 'idempotency_in_progress');
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(80_000);
    // Only TIDY-687's fence makes a rerun under a claim this request does not hold safe.
    expect(retry.lookups).toEqual([]);
    expect(retry.transacts).toEqual([]);
    expect(await storedNodes(first.transacts[0].map((step) => String(step.mutation.id)))).toEqual([]);
    expect([...claims.keys()].every((key) => key.startsWith('v1-idempotency-claim:'))).toBe(true);
  });

  it('keeps a key bound to its set when the commit is acknowledged as failed, so a retry replays it, also once encryption is on', async () => {
    const claims = new Map<string, string>();
    const idempotencyKey = `record-set-${randomUUID()}`;
    const first = servicesAround({ idempotencyStore: claimStore(claims), loseCommitAcknowledgement: true });
    const failed = await first.send({ text, idempotencyKey });
    expect(failed.status, await failed.clone().text()).toBe(500);
    // The set committed, so its key settles rather than being released.
    expect([...claims.values()].map((value) => (JSON.parse(value) as { state: string }).state)).toEqual(['completed']);
    const rows = await storedNodes(first.transacts[0].map((step) => String(step.mutation.id)));
    expect(rows).toHaveLength(5);
    await seed(encryption(true));
    try {
      const retry = servicesAround({ idempotencyStore: claimStore(claims) });
      const replayed = await retry.send({ text, idempotencyKey });
      expect(replayed.headers.get('idempotent-replayed')).toBe('true');
      expect((await created(replayed)).map((row) => row.id)).toEqual(first.transacts[0].map((step) => step.mutation.id));
      expect(retry.transacts).toEqual([]);
    } finally {
      await seed(encryption(false));
    }
  });

  it('refuses text or a title holding the NUL character before writing', async () => {
    const { send, transacts } = servicesAround();
    const textResponse = await send({ text: 'Plain\u0000line' });
    await problem(textResponse.clone(), 422, 'validation_failed');
    expect(await textResponse.json()).toMatchObject({
      errors: [{ pointer: '/text', detail: 'text may not hold the NUL character (U+0000).' }]
    });
    const titleResponse = await send({ text: 'Plain line', title: 'Ti\u0000tle' });
    await problem(titleResponse.clone(), 422, 'validation_failed');
    expect(await titleResponse.json()).toMatchObject({
      errors: [{ pointer: '/title', detail: 'title may not hold the NUL character (U+0000).' }]
    });
    expect(transacts).toEqual([]);
  });

  it('refuses input it cannot store before writing', async () => {
    const { send, transacts } = servicesAround();
    await problem(await send({ text: ' \n\t' }), 422, 'validation_failed');
    await problem(await send({ text: Array.from({ length: 100 }, (_, line) => `Line ${line}`).join('\n') }), 422, 'validation_failed');
    expect(await created(await send({ text: Array.from({ length: 99 }, (_, line) => `Line ${line}`).join('\n') }))).toHaveLength(100);
    expect(transacts).toHaveLength(1);
  });
});
