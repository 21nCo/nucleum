import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DatafnExecutorError } from '@datafn/server';
import { createMemoryRuntimeStores } from '@superfunctions/db/adapters/memory';
import { stripNullsForNonNullableFields, type DatafnResourceSchema } from '@datafn/core';
import { nucleumDatafnSchema } from '@nucleum/schema/datafn';
import type { AuthFnSession } from 'authfn';
import type { ConditionalKVStoreAdapter } from '@superfunctions/db';
import type { SyncServer } from '../datafn/server.js';
import { resolveAccountUserNamespace } from '../datafn/namespace.js';
import { createMapAtomicKv } from '../testing/atomic-kv.js';
import { createInterfaceApiRouter, type InterfaceApiServices, type StoredReader, type StoredTransaction } from './router.js';

/**
 * Routes against an executor that behaves like DataFn on PostgreSQL: numeric
 * columns come back as strings, ascending sorts put nulls last and descending
 * ones first, strings compare by code point, a single mutation's conflict is
 * thrown as a 409 executor error, and no replay record survives a write (as
 * after an interruption between the insert and saving it). A transact call
 * runs its mutation (checking an update's `if` guard on the stored row, and
 * failing a merge on a missing row as DataFn's strict adapters do) and sets
 * `updatedAt` as DataFn's timestamps capability does. Like a database
 * transaction, a transact call runs the router's in-transaction check
 * (`inWriteTransaction`) after its mutation and undoes the mutation when the
 * check throws; the check reads rows by id, outside the counted queries,
 * never with a query step in the transact call.
 */

type Row = Record<string, unknown>;
type Ops = Record<string, unknown>;

const NUMERIC = new Set(['dateUnix', 'completedAtUnix', 'minutes']);

function compare(field: string, a: unknown, b: unknown): number {
  if (NUMERIC.has(field)) return Number(a) - Number(b);
  const left = String(a);
  const right = String(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

function matches(field: string, value: unknown, condition: unknown): boolean {
  const ops: Ops = typeof condition === 'object' && condition !== null && !Array.isArray(condition)
    ? condition as Ops
    : { eq: condition };
  return Object.entries(ops).every(([op, operand]) => {
    const present = value !== null && value !== undefined;
    switch (op) {
      case 'eq': return present && compare(field, value, operand) === 0;
      case 'gt': return present && compare(field, value, operand) > 0;
      case 'lt': return present && compare(field, value, operand) < 0;
      case 'ne': return value !== operand;
      case 'in': return (operand as unknown[]).includes(value);
      case 'is_null': return present !== operand;
      case 'is_not_null': return present === operand;
      default: throw new Error(`unsupported operator ${op}`);
    }
  });
}

function sortRows(rows: Row[], sort: string[]): Row[] {
  return [...rows].sort((a, b) => {
    for (const term of sort) {
      const descending = term.startsWith('-');
      const field = term.replace(/^-/, '');
      const left = a[field] ?? null;
      const right = b[field] ?? null;
      if (left === null && right === null) continue;
      // PostgreSQL: NULLS LAST ascending, NULLS FIRST descending.
      if (left === null) return descending ? -1 : 1;
      if (right === null) return descending ? 1 : -1;
      const order = compare(field, left, right);
      if (order !== 0) return descending ? -order : order;
    }
    return 0;
  });
}

function createPostgresLikeServices(rows: Row[], overrides: Partial<InterfaceApiServices> = {}) {
  const queries: Row[] = [];
  const mutations: Row[] = [];
  /** Each `readStored` lookup: the resource, id and namespace it was bounded by. */
  const storedReads: Row[] = [];
  let clock = 1_800_000_000_000;
  /** Holds each mutation until the returned promise resolves, when set. */
  let gate: (() => Promise<void>) | null = null;
  /** Runs before each query, when set; it may change rows or throw. */
  let beforeQuery: ((count: number) => void) | null = null;
  /** Runs once after a transact call commits and before it returns, when set. */
  let afterCommit: (() => Promise<void>) | null = null;
  /** Whether an insert stamps `createdAt` with this process's clock, as DataFn's timestamps capability does. */
  let stampCreated = false;
  /** The in-transaction check of the write running in the current async context. */
  const checks = new AsyncLocalStorage<(transaction: StoredTransaction) => Promise<void>>();
  const readRow: StoredReader = async (resource, id, namespace) => {
    storedReads.push({ resource, id, namespace });
    const found = rows.find((row) => row.resource === resource && row.id === id);
    if (!found) return null;
    const { resource: _, ...row } = found;
    return { ...row };
  };
  const findRows: StoredTransaction['find'] = async (model, where) => rows
    .filter((row) => row.resource === model && where.every((clause) => clause.operator === 'in'
      ? (clause.value as unknown[]).includes(row[clause.field])
      : row[clause.field] === clause.value))
    .map(({ resource: _, ...row }) => ({ ...row }));
  /** A query's rows; DataFn's query path, unlike a transact read, hides trashed rows. */
  const select = (payload: Row, hideTrashed: boolean) => {
    const filters = (payload.filters ?? {}) as Row;
    const selected = rows.filter((row) => row.resource === payload.resource &&
      !(hideTrashed && row.trashedAt != null && (payload.metadata as Row | undefined)?.includeTrashed !== true) &&
      Object.entries(filters).every(([field, condition]) => matches(field, row[field], condition)));
    const sorted = sortRows(selected, (payload.sort as string[] | undefined) ?? ['id']);
    const limit = payload.limit as number | undefined;
    if (limit !== undefined && limit > 100) throw new DatafnExecutorError({ code: 'DFQL_INVALID', message: 'limit' }, 400);
    // DataFn reads leave out unset non-nullable fields stored as null.
    const schema = nucleumDatafnSchema.resources.find((entry) => entry.name === payload.resource) as DatafnResourceSchema | undefined;
    return {
      data: (limit === undefined ? sorted : sorted.slice(0, limit))
        .map(({ resource: _, ...row }) => stripNullsForNonNullableFields(row, schema))
    };
  };
  const write = async (payload: Row) => {
    mutations.push(payload);
    if (gate) await gate();
    const existing = rows.find((row) => row.resource === payload.resource && row.id === payload.id);
    if (payload.operation === 'insert') {
      if (existing) {
        // As DataFn's executor does for one mutation's CONFLICT envelope.
        throw new DatafnExecutorError({ code: 'CONFLICT', message: 'Record already exists', details: { path: 'id' } }, 409);
      }
      rows.push({ resource: payload.resource, id: payload.id, ...(payload.record as Row), ...(stampCreated ? { createdAt: Date.now() } : {}), updatedAt: ++clock });
      return { ok: true, affectedIds: [payload.id], deduped: false };
    }
    const guard = payload.if as Row | undefined;
    // DataFn fails a guard on a missing row, or one the condition does not match.
    if (guard && (!existing || !Object.entries(guard).every(([field, condition]) => matches(field, existing[field], condition)))) {
      return { ok: false, affectedIds: [], errors: [{ code: 'CONFLICT', message: 'Guard condition not met', path: 'if' }], deduped: false };
    }
    if (!existing) {
      return { ok: false, affectedIds: [], errors: [{ code: 'NOT_FOUND', message: `Record not found: ${String(payload.id)}`, path: 'id' }], deduped: false };
    }
    Object.assign(existing, payload.record, { updatedAt: ++clock });
    return { ok: true, affectedIds: [payload.id], deduped: false };
  };
  const executor = {
    async query(payload: Row) {
      queries.push(payload);
      beforeQuery?.(queries.length);
      if ('cursor' in payload) throw new Error('the router must not rely on DataFn cursors');
      return select(payload, true);
    },
    async mutate(payload: Row) {
      return write(payload);
    },
    async transact(payload: { steps: { mutation?: Row; query?: Row }[] }) {
      const [step] = payload.steps;
      // DataFn loads every row of the resource for a transact query step.
      if (payload.steps.length !== 1 || !step?.mutation) throw new Error('the router transacts one mutation and no query');
      const check = checks.getStore();
      const mutation = step.mutation;
      const index = rows.findIndex((row) => row.resource === mutation.resource && row.id === mutation.id);
      const prior = index === -1 ? undefined : structuredClone(rows[index]);
      let result: Row;
      try {
        result = await write(mutation);
      } catch (error) {
        // In a transact call a step's conflict comes back as a failed step.
        if (!(error instanceof DatafnExecutorError) || error.code !== 'CONFLICT') throw error;
        result = { ok: false, errors: [{ code: 'CONFLICT', message: error.message, path: 'id' }] };
      }
      if (result.ok === true && check) {
        try {
          await check({ read: readRow, find: findRows });
        } catch {
          // The transaction rolls back: only this mutation's change is undone.
          const at = rows.findIndex((row) => row.resource === mutation.resource && row.id === mutation.id);
          if (prior === undefined) rows.splice(at, 1);
          else rows.splice(at, 1, prior);
          throw new DatafnExecutorError({ code: 'INTERNAL', message: 'Transaction failed' }, 400);
        }
      }
      const next = afterCommit;
      afterCommit = null;
      await next?.();
      return { ok: result.ok === true, results: [result] };
    },
    async search() {
      return { results: [] };
    }
  };
  const session = {
    type: 'api-key',
    credential: { type: 'api-key', id: 'key-1' },
    actorId: 'user-1',
    actorType: 'user',
    scopes: ['pointron:read', 'pointron:write']
  };
  const services: InterfaceApiServices = {
    authenticate: () => session as unknown as AuthFnSession,
    getSyncServer: async () => ({ executor }) as unknown as SyncServer,
    readStored: readRow,
    findStored: findRows,
    inWriteTransaction: (check, write) => checks.run(check, write),
    ...overrides
  };
  return {
    services,
    queries,
    mutations,
    storedReads,
    hold: (next: (() => Promise<void>) | null) => { gate = next; },
    afterCommit: (next: (() => Promise<void>) | null) => { afterCommit = next; },
    onQuery: (next: ((count: number) => void) | null) => { beforeQuery = next; },
    stampCreatedAt: () => { stampCreated = true; }
  };
}

/** Services whose in-transaction reads pass through `map`. */
function mapTransactionReads(services: InterfaceApiServices, map: (read: StoredReader) => StoredReader): InterfaceApiServices {
  return {
    ...services,
    inWriteTransaction: (check, write) =>
      services.inWriteTransaction((transaction) => check({ ...transaction, read: map(transaction.read) }), write)
  };
}

async function send(services: InterfaceApiServices, path: string, init: RequestInit = {}): Promise<Response> {
  const router = createInterfaceApiRouter('pointron', services);
  return router.handle(new Request(`http://api.test${path}`, {
    ...init,
    headers: { authorization: 'Bearer test-app-account-token', 'content-type': 'application/json', ...init.headers }
  }));
}

function task(id: string, dateUnix: string | null): Row {
  return { resource: 'task', id, label: `Task ${id}`, isChecked: false, dateUnix, minutes: '25' };
}

/** A cursor as a client could build one by hand. */
function handCursor(cursor: Row): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

async function readAll(services: InterfaceApiServices, query: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const response = await send(services, `/v1/pointron/tasks?${query}${cursor ? `&cursor=${cursor}` : ''}`);
    const page = await response.json() as { data: Row[]; nextCursor: string | null };
    expect(response.status, JSON.stringify(page)).toBe(200);
    ids.push(...page.data.map((row) => String(row.id)));
    cursor = page.nextCursor;
    pages += 1;
  } while (cursor && pages < 20);
  return ids;
}

describe('v1 routes on PostgreSQL-like storage', () => {
  it('serializes numeric columns as JSON numbers', async () => {
    const { services } = createPostgresLikeServices([task('task:a', '1700000000000')]);
    const one = await (await send(services, '/v1/pointron/tasks/task:a')).json() as Row;
    expect(one).toMatchObject({ dateUnix: 1_700_000_000_000, minutes: 25 });
    const list = await (await send(services, '/v1/pointron/tasks')).json() as { data: Row[] };
    expect(list.data[0]).toMatchObject({ dateUnix: 1_700_000_000_000, minutes: 25 });
  });

  it('pages a nullable numeric sort in both directions without skipping or repeating a row', async () => {
    const rows = [
      task('task:a', '900'), task('task:b', null), task('task:c', '1000'), task('task:d', '900'),
      task('task:e', null), task('task:f', '20')
    ];
    for (const sort of ['dateUnix', '-dateUnix']) {
      for (const limit of [1, 2, 4]) {
        const { services } = createPostgresLikeServices(rows.map((row) => ({ ...row })));
        const seen: Row[] = [];
        let cursor: string | null = null;
        let pages = 0;
        do {
          const response = await send(services, `/v1/pointron/tasks?sort=${sort}&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
          const page = await response.json() as { data: Row[]; nextCursor: string | null };
          expect(response.status, JSON.stringify(page)).toBe(200);
          seen.push(...page.data);
          cursor = page.nextCursor;
          pages += 1;
        } while (cursor && pages < 20);
        const expected = sort === 'dateUnix'
          ? ['task:f', 'task:a', 'task:d', 'task:c', 'task:b', 'task:e']
          : ['task:c', 'task:a', 'task:d', 'task:f', 'task:b', 'task:e'];
        expect(seen.map((row) => row.id), `${sort} limit ${limit}`).toEqual(expected);
      }
    }
  });

  it('pages a full-size page and reports the end of the list', async () => {
    const rows = Array.from({ length: 101 }, (_, index) => task(`task:${String(index).padStart(3, '0')}`, String(index)));
    const { services } = createPostgresLikeServices(rows);
    const first = await (await send(services, '/v1/pointron/tasks?sort=dateUnix&limit=100')).json() as { data: Row[]; nextCursor: string | null };
    expect(first.data).toHaveLength(100);
    expect(first.nextCursor).not.toBeNull();
    const second = await (await send(services, `/v1/pointron/tasks?sort=dateUnix&limit=100&cursor=${first.nextCursor}`))
      .json() as { data: Row[]; nextCursor: string | null };
    expect(second.data.map((row) => row.id)).toEqual(['task:100']);
    expect(second.nextCursor).toBeNull();
  });

  it('delivers a row whose sort value changes between segment reads once, and continues after it', async () => {
    const rows = [
      { ...task('task:a', null), completedAtUnix: '100' },
      { ...task('task:b', null), completedAtUnix: '200' },
      { ...task('task:c', null), completedAtUnix: null },
      { ...task('task:d', null), completedAtUnix: null }
    ];
    const { services, onQuery } = createPostgresLikeServices(rows);
    // After the first segment read task:a, a concurrent uncheck nulls it.
    onQuery((count) => {
      if (count === 2) rows[0].completedAtUnix = null;
    });
    const response = await send(services, '/v1/pointron/tasks?sort=completedAtUnix&limit=3');
    const page = await response.json() as { data: Row[]; nextCursor: string };
    expect(page.data.map((row) => row.id)).toEqual(['task:a', 'task:b', 'task:c']);
    onQuery(null);
    const next = await (await send(services, `/v1/pointron/tasks?sort=completedAtUnix&limit=3&cursor=${page.nextCursor}`))
      .json() as { data: Row[]; nextCursor: string | null };
    expect(next.data.map((row) => row.id)).toEqual(['task:d']);
    expect(next.nextCursor).toBeNull();
  });

  it('keeps an equality filter on the sort field and refuses a cursor that contradicts it', async () => {
    const rows = [task('task:a', '900'), task('task:d', '900'), task('task:f', '20')];
    const { services } = createPostgresLikeServices(rows);
    expect(await readAll(services, 'dateUnix=900&sort=dateUnix&limit=1')).toEqual(['task:a', 'task:d']);
    const contradicting = handCursor({ sort: 'dateUnix', value: 20, id: 'task:a' });
    const response = await send(services, `/v1/pointron/tasks?dateUnix=900&sort=dateUnix&cursor=${contradicting}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'invalid_parameter' });
  });

  it('refuses a cursor value of the wrong kind before querying and accepts numeric strings', async () => {
    const { services, queries } = createPostgresLikeServices([task('task:a', '900'), task('task:f', '20')]);
    const wrong = await send(services, `/v1/pointron/tasks?sort=dateUnix&cursor=${handCursor({ sort: 'dateUnix', value: 'abc', id: 'task:a' })}`);
    expect(wrong.status).toBe(400);
    expect(wrong.headers.get('content-type')).toContain('application/problem+json');
    expect(await wrong.json()).toMatchObject({ code: 'invalid_parameter' });
    expect(queries).toHaveLength(0);
    const numeric = await send(services, `/v1/pointron/tasks?sort=dateUnix&cursor=${handCursor({ sort: 'dateUnix', value: '20', id: 'task:f' })}`);
    expect(numeric.status).toBe(200);
    expect((await numeric.json() as { data: Row[] }).data.map((row) => row.id)).toEqual(['task:a']);
  });

  it('refuses a cursor that is not a whole number on an integer sort before querying', async () => {
    const rows = ['task:a', 'task:b', 'task:c'].map((id, index) => ({ ...task(id, '900'), createdAt: 1000 + index }));
    const { services, queries } = createPostgresLikeServices(rows);
    for (const value of [1.5, 1e30, '1.5']) {
      const response = await send(services, `/v1/pointron/tasks?sort=createdAt&cursor=${handCursor({ sort: 'createdAt', value, id: 'task:a' })}`);
      expect(response.status, String(value)).toBe(400);
      expect(response.headers.get('content-type')).toContain('application/problem+json');
      expect(await response.json()).toMatchObject({ code: 'invalid_parameter', parameter: 'cursor' });
    }
    expect(queries).toHaveLength(0);
    const whole = await send(services, `/v1/pointron/tasks?sort=createdAt&cursor=${handCursor({ sort: 'createdAt', value: 1000, id: 'task:a' })}`);
    expect(whole.status).toBe(200);
    expect((await whole.json() as { data: Row[] }).data.map((row) => row.id)).toEqual(['task:b', 'task:c']);
  });

  it.each([
    { name: 'a failed result', fail: () => ({ ok: false, errors: [{ code: 'INTERNAL', message: 'Failed query', path: '$' }] }) },
    { name: 'a thrown internal error', fail: () => { throw new DatafnExecutorError({ code: 'INTERNAL', message: 'Internal error' }, 500); } },
    // DataFn's transact handler sends its own failures with HTTP 400.
    { name: 'a transact failure sent as a 400', fail: () => {
      throw new DatafnExecutorError({ code: 'INTERNAL', message: 'Transaction failed: example internal detail' }, 400);
    } }
  ])('answers 422 when the referenced record is removed while the write runs ($name)', async ({ fail }) => {
    const rows: Row[] = [{ resource: 'objective', id: 'objective:g', label: 'Goal' }];
    const base = createPostgresLikeServices(rows);
    const executor = (await base.services.getSyncServer()).executor as unknown as Record<string, unknown>;
    let removed = true;
    const services: InterfaceApiServices = {
      ...base.services,
      getSyncServer: async () => ({
        executor: {
          ...executor,
          // The objective goes away after the reference check, so the
          // database refuses the write with a foreign-key failure.
          transact: async () => {
            if (removed) rows.splice(rows.findIndex((row) => row.id === 'objective:g'), 1);
            return { ok: false, results: [fail()] };
          }
        }
      }) as unknown as SyncServer
    };
    const response = await send(services, '/v1/pointron/tasks', {
      method: 'POST',
      body: JSON.stringify({ label: 'Late', dateUnix: 900, objectiveId: 'objective:g' })
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: 'validation_failed',
      errors: [expect.objectContaining({ pointer: '/objectiveId' })]
    });
    // A failure while the reference still exists stays an internal error.
    rows.push({ resource: 'objective', id: 'objective:g', label: 'Goal' });
    removed = false;
    const other = await send(services, '/v1/pointron/tasks', {
      method: 'POST',
      body: JSON.stringify({ label: 'Late', dateUnix: 900, objectiveId: 'objective:g' })
    });
    expect(other.status).toBe(500);
  });

  it.each([
    { method: 'PATCH', path: '/v1/pointron/tasks/task:a', operation: 'merge', status: 200, body: { label: 'Renamed' }, other: { label: 'Other' } },
    { method: 'POST', path: '/v1/pointron/tasks', operation: 'insert', status: 201,
      body: { label: 'Created', dateUnix: 1_700_000_000_000 }, other: { label: 'Other', dateUnix: 1_700_000_000_000 } }
  ])('answers a stored $method with the committed record when every later read fails, and keeps its key bound', async (write) => {
    const { services, mutations, hold, onQuery } = createPostgresLikeServices([task('task:a', null)], {
      idempotencyStore: createMemoryRuntimeStores().atomicKv,
      logError: () => undefined
    });
    hold(async () => {
      hold(null);
      // From the write on, every separate read is refused, as by an exhausted query quota.
      onQuery(() => {
        throw new DatafnExecutorError({ code: 'RATE_LIMITED', message: 'Too many requests' }, 429);
      });
    });
    const headers = { 'idempotency-key': 'later-reads-fail' };
    const first = await send(services, write.path, { method: write.method, headers, body: JSON.stringify(write.body) });
    const record = await first.json() as Row;
    expect(first.status, JSON.stringify(record)).toBe(write.status);
    expect(first.headers.get('idempotent-replayed')).toBeNull();
    expect(record).toMatchObject(write.body);
    if (write.method === 'POST') {
      expect(first.headers.get('location')).toBe(`/v1/pointron/tasks/${encodeURIComponent(String(record.id))}`);
    }
    onQuery(null);
    expect(await (await send(services, `/v1/pointron/tasks/${String(record.id)}`)).json()).toEqual(record);
    const other = await send(services, write.path, { method: write.method, headers, body: JSON.stringify(write.other) });
    expect(other.status).toBe(422);
    expect(await other.json()).toMatchObject({ code: 'idempotency_key_reused' });
    const retry = await send(services, write.path, { method: write.method, headers, body: JSON.stringify(write.body) });
    expect(retry.status).toBe(write.status);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');
    expect(await retry.json()).toEqual(record);
    expect(mutations.filter((mutation) => mutation.operation === write.operation)).toHaveLength(1);
  });

  it.each([
    { change: 'deleted', status: 404, code: 'not_found', apply: (rows: Row[]) => rows.splice(rows.findIndex((row) => row.id === 'task:a'), 1) },
    { change: 'trashed', status: 409, code: 'read_only', apply: (rows: Row[]) => { rows[0].trashedAt = 1_700_000_000_000; } },
    { change: 'archived', status: 409, code: 'read_only', apply: (rows: Row[]) => { rows[0].isArchived = true; } }
  ])('answers $status and changes nothing when the task is $change between the visibility check and the merge', async ({ change, status, code, apply }) => {
    const rows = [task('task:a', null)];
    const { services, mutations, hold } = createPostgresLikeServices(rows, {
      idempotencyStore: createMemoryRuntimeStores().atomicKv
    });
    hold(async () => {
      hold(null);
      apply(rows);
    });
    const headers = { 'idempotency-key': `lost-race-${change}` };
    const response = await send(services, '/v1/pointron/tasks/task:a', {
      method: 'PATCH', headers, body: JSON.stringify({ label: 'Renamed' })
    });
    expect(response.status).toBe(status);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
    expect(await response.json()).toMatchObject({ code });
    expect(mutations).toEqual([expect.objectContaining({
      operation: 'merge',
      if: expect.objectContaining({ trashedAt: { is_null: true }, isArchived: { ne: true } })
    })]);
    expect(rows.filter((row) => row.label === 'Renamed')).toEqual([]);
    expect(rows).toHaveLength(change === 'deleted' ? 0 : 1);
  });

  it('replays a keyed create whose replay record was lost and refuses the key with another body', async () => {
    const rows: Row[] = [];
    const { services } = createPostgresLikeServices(rows);
    const headers = { 'idempotency-key': 'interrupted-create' };
    const body = JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 });
    const first = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
    expect(first.status).toBe(201);
    const created = await first.json() as Row;
    const retry = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
    expect(retry.status).toBe(201);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');
    expect((await retry.json() as Row).id).toBe(created.id);
    const other = await send(services, '/v1/pointron/tasks', {
      method: 'POST', headers, body: JSON.stringify({ label: 'Other', dateUnix: 1_700_000_000_000 })
    });
    expect(other.status).toBe(422);
    expect((await other.json() as Row).code).toBe('idempotency_key_reused');
    expect(rows.filter((row) => row.resource === 'task')).toHaveLength(1);
  });

  it('updates once for overlapping requests with one Idempotency-Key and replays the finished one', async () => {
    const rows = [task('task:a', null)];
    const { services, mutations, hold } = createPostgresLikeServices(rows, {
      idempotencyStore: createMemoryRuntimeStores().atomicKv
    });
    let release!: () => void;
    const reached = new Promise<void>((resolve) => {
      hold(() => {
        resolve();
        return new Promise<void>((done) => { release = done; });
      });
    });
    const patch = { method: 'PATCH', headers: { 'idempotency-key': 'check-once' }, body: JSON.stringify({ isChecked: true }) };
    const first = send(services, '/v1/pointron/tasks/task:a', patch);
    await reached;
    const overlapping = await send(services, '/v1/pointron/tasks/task:a', patch);
    expect(overlapping.status).toBe(409);
    expect(overlapping.headers.get('retry-after')).toBe('1');
    expect((await overlapping.json() as Row).code).toBe('idempotency_in_progress');
    release();
    const done = await first;
    expect(done.status).toBe(200);
    const written = await done.json() as Row;
    expect(written.completedAtUnix).toEqual(expect.any(Number));
    hold(null);
    const retry = await send(services, '/v1/pointron/tasks/task%3Aa/', patch);
    expect(retry.status).toBe(200);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');
    expect(await retry.json()).toEqual(written);
    expect(mutations.filter((mutation) => mutation.operation === 'merge')).toHaveLength(1);
  });

  it('frees an update key whose write fails so the retry writes', async () => {
    const { services, mutations, hold } = createPostgresLikeServices([task('task:a', null)], {
      idempotencyStore: createMemoryRuntimeStores().atomicKv,
      logError: () => undefined
    });
    hold(async () => {
      hold(null);
      throw new DatafnExecutorError({ code: 'INTERNAL', message: 'database unavailable' }, 500);
    });
    const patch = { method: 'PATCH', headers: { 'idempotency-key': 'retry-after-failure' }, body: JSON.stringify({ label: 'Renamed' }) };
    expect((await send(services, '/v1/pointron/tasks/task:a', patch)).status).toBe(500);
    const retry = await send(services, '/v1/pointron/tasks/task:a', patch);
    expect(retry.status).toBe(200);
    expect(retry.headers.get('idempotent-replayed')).toBeNull();
    expect(await retry.json()).toMatchObject({ label: 'Renamed' });
    expect(mutations).toHaveLength(2);
  });

  describe('Idempotency-Key claims through ApiFn request idempotency', () => {
    /** An atomic conditional KV store over a Map, so a test can read the claim records it holds. */
    function mapStore(values = new Map<string, string>()): { values: Map<string, string>; store: ConditionalKVStoreAdapter } {
      return { values, store: createMapAtomicKv(values) };
    }

    const stores = [
      { name: 'the Node runtime store', create: (): ConditionalKVStoreAdapter => {
        const { atomicKv } = createMemoryRuntimeStores();
        if (!atomicKv) throw new Error('The Node runtime stores have no atomic KV store.');
        return atomicKv;
      } },
      { name: 'an atomic store fake', create: () => mapStore().store }
    ];

    const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
    /** Where the protocol before ApiFn kept the claim of user-1's PATCH of task:a with `key`. */
    const legacyClaimKey = (key: string) => `v1-idempotency:${sha256(JSON.stringify(['user-1', 'pointron', 'update', 'task', 'task:a', key]))}`;
    const patchWith = (key: string, body: Row) => ({ method: 'PATCH', headers: { 'idempotency-key': key }, body: JSON.stringify(body) });

    /** Runs `test` with only `Date` faked, so a claim's lease can run out without waiting. */
    async function withClock(test: (advance: (ms: number) => void) => Promise<void>): Promise<void> {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
      try {
        await test((ms) => vi.setSystemTime(Date.now() + ms));
      } finally {
        vi.useRealTimers();
      }
    }

    /** Holds the next mutation until the returned function lets it run, or fails it with `error`. */
    function holdNext(hold: (next: (() => Promise<void>) | null) => void) {
      let finish!: (error?: Error) => void;
      const reached = new Promise<void>((resolve) => {
        hold(() => {
          hold(null);
          resolve();
          return new Promise<void>((done, fail) => { finish = (error) => (error ? fail(error) : done()); });
        });
      });
      return { reached, finish: (error?: Error) => finish(error) };
    }

    it.each(stores)('honours claims the previous protocol wrote, without writing their shape, on $name', async ({ create }) => {
      const store = create();
      const { services, mutations } = createPostgresLikeServices([task('task:a', null)], { idempotencyStore: store });
      const body = { label: 'Renamed' };
      const fingerprint = sha256(JSON.stringify(body));
      const done = JSON.stringify({ fingerprint, state: 'done' });
      const pending = JSON.stringify({ fingerprint, state: 'pending', owner: 'previous-instance' });
      await store.set({ key: legacyClaimKey('legacy-done'), value: done, ttlSeconds: 86_400 });
      await store.set({ key: legacyClaimKey('legacy-pending'), value: pending, ttlSeconds: 60 });
      await store.set({ key: legacyClaimKey('legacy-unreadable'), value: 'not a claim', ttlSeconds: 60 });

      const replayed = await send(services, '/v1/pointron/tasks/task:a', patchWith('legacy-done', body));
      expect(replayed.status).toBe(200);
      expect(replayed.headers.get('idempotent-replayed')).toBe('true');
      const reused = await send(services, '/v1/pointron/tasks/task:a', patchWith('legacy-done', { label: 'Other' }));
      expect(reused.status).toBe(422);
      expect(await reused.json()).toMatchObject({ code: 'idempotency_key_reused' });
      const waiting = await send(services, '/v1/pointron/tasks/task:a', patchWith('legacy-pending', body));
      expect(waiting.status).toBe(409);
      expect(waiting.headers.get('retry-after')).toBe('1');
      expect(await waiting.json()).toMatchObject({ code: 'idempotency_in_progress' });
      // An unreadable claim was being written, as the previous protocol read it.
      const unreadable = await send(services, '/v1/pointron/tasks/task:a', patchWith('legacy-unreadable', body));
      expect(unreadable.status).toBe(409);
      expect(unreadable.headers.get('retry-after')).toBe('1');
      expect(await unreadable.json()).toMatchObject({ code: 'idempotency_in_progress' });
      expect(mutations).toEqual([]);
      // The old claims are read as they were and never rewritten.
      expect(await store.get(legacyClaimKey('legacy-done'))).toBe(done);
      expect(await store.get(legacyClaimKey('legacy-pending'))).toBe(pending);
      expect(await store.get(legacyClaimKey('legacy-unreadable'))).toBe('not a claim');
      // A fresh key writes no claim in the old shape.
      expect((await send(services, '/v1/pointron/tasks/task:a', patchWith('fresh', body))).status).toBe(200);
      expect(await store.get(legacyClaimKey('fresh'))).toBeNull();
    });

    it('writes no claim in the previous protocol\'s shape for a settled, a released or a lapsed key', async () => {
      await withClock(async (advance) => {
        const { values, store } = mapStore();
        const rows = [task('task:a', null)];
        const { services, hold } = createPostgresLikeServices(rows, { idempotencyStore: store, logError: () => undefined });
        const post = (key: string) => ({ method: 'POST', headers: { 'idempotency-key': key }, body: JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 }) });
        expect((await send(services, '/v1/pointron/tasks', post('settled'))).status).toBe(201);
        expect((await send(services, '/v1/pointron/tasks/task:a', patchWith('settled', { label: 'Renamed' }))).status).toBe(200);
        const slow = holdNext(hold);
        void send(services, '/v1/pointron/tasks', post('lapsed'));
        await slow.reached;
        advance(61_000);
        expect((await send(services, '/v1/pointron/tasks', post('lapsed'))).status).toBe(409);
        // Refused after claiming its key, so the claim is released.
        rows.push({ resource: 'kv', id: 'kv:nucleum:e2ee', value: { version: 1, enabled: true, updatedAt: 1 } });
        const refused = await send(services, '/v1/pointron/tasks', post('released'));
        expect(refused.status).toBeGreaterThanOrEqual(400);
        expect(refused.status).toBeLessThan(500);
        const states = [...values.values()].map((value) => (JSON.parse(value) as Row).state).sort();
        expect(states).toEqual(['completed', 'completed', 'pending', 'released']);
        expect([...values.keys()].filter((key) => !key.startsWith('v1-idempotency-claim:'))).toEqual([]);
      });
    });

    it.each(stores)('keeps a lapsed update claim bound to its body and writes once, on $name', async ({ create }) => {
      await withClock(async (advance) => {
        const { services, mutations, hold } = createPostgresLikeServices([task('task:a', null)], { idempotencyStore: create() });
        const patch = patchWith('slow-write', { label: 'Renamed' });
        const slow = holdNext(hold);
        const first = send(services, '/v1/pointron/tasks/task:a', patch);
        await slow.reached;
        const attempts = mutations.length;
        const early = await send(services, '/v1/pointron/tasks/task:a', patch);
        expect(early.status).toBe(409);
        expect(early.headers.get('retry-after')).toBe('1');
        advance(61_000);
        // Past the lease nothing shows whether the write committed, so the key is never reopened.
        const lapsed = await send(services, '/v1/pointron/tasks/task:a', patch);
        expect(lapsed.status).toBe(409);
        const problemBody = await lapsed.json() as Row;
        expect(problemBody).toMatchObject({ code: 'idempotency_in_progress' });
        // The write may have applied, so the answer never sends the client to a fresh key.
        expect(String(problemBody.detail)).not.toMatch(/new key/);
        expect(Number(lapsed.headers.get('retry-after'))).toBeGreaterThan(80_000);
        const other = await send(services, '/v1/pointron/tasks/task:a', patchWith('slow-write', { label: 'Other' }));
        expect(other.status).toBe(422);
        expect(await other.json()).toMatchObject({ code: 'idempotency_key_reused' });
        // No mutation reached DataFn under the claim the retries do not hold.
        expect(mutations).toHaveLength(attempts);
        // The slow holder still settles its own claim, and retries replay it.
        slow.finish();
        const done = await first;
        expect(done.status).toBe(200);
        const written = await done.json() as Row;
        const replay = await send(services, '/v1/pointron/tasks/task:a', patch);
        expect(replay.status).toBe(200);
        expect(replay.headers.get('idempotent-replayed')).toBe('true');
        expect(await replay.json()).toEqual(written);
        expect(mutations.filter((mutation) => mutation.operation === 'merge')).toHaveLength(1);
      });
    });

    it.each(stores)('answers a lapsed update whose holder committed 409 with Retry-After, without replaying or writing again, on $name', async ({ create }) => {
      await withClock(async (advance) => {
        const kv = create();
        const { services, mutations, queries, storedReads } = createPostgresLikeServices([task('task:a', null)], { logError: () => undefined });
        const patch = patchWith('committed-update', { label: 'Renamed' });
        // The holder commits, then its settle never lands (a lost process or a store outage).
        expect((await send({ ...services, idempotencyStore: unsettledStore(kv) }, '/v1/pointron/tasks/task:a', patch)).status).toBe(200);
        advance(61_000);
        const merges = mutations.length;
        const reads = queries.length + storedReads.length;
        const retry = await send({ ...services, idempotencyStore: kv }, '/v1/pointron/tasks/task:a', patch);
        expect(retry.status).toBe(409);
        expect(retry.headers.get('idempotent-replayed')).toBeNull();
        expect(await retry.json()).toMatchObject({ code: 'idempotency_in_progress' });
        expect(Number(retry.headers.get('retry-after'))).toBeGreaterThan(80_000);
        expect(mutations).toHaveLength(merges);
        expect(queries.length + storedReads.length).toBe(reads);
      });
    });

    it.each([
      { name: 'deleted', change: (rows: Row[]) => { rows.splice(rows.findIndex((row) => row.id === 'task:a'), 1); } },
      { name: 'trashed', change: (rows: Row[]) => { (rows.find((row) => row.id === 'task:a') as Row).trashedAt = 1_800_000_000_500; } }
    ])('answers a lapsed update whose target was $name since 409 with Retry-After, and another body 422, never 404', async ({ change }) => {
      await withClock(async (advance) => {
        const kv = mapStore().store;
        const rows = [task('task:a', null)];
        const { services, mutations } = createPostgresLikeServices(rows, { logError: () => undefined });
        const patch = patchWith('gone-target', { label: 'Renamed' });
        // The holder commits, then its settle never lands.
        expect((await send({ ...services, idempotencyStore: unsettledStore(kv) }, '/v1/pointron/tasks/task:a', patch)).status).toBe(200);
        change(rows);
        advance(61_000);
        const retry = await send({ ...services, idempotencyStore: kv }, '/v1/pointron/tasks/task:a', patch);
        expect(retry.status).toBe(409);
        expect(await retry.json()).toMatchObject({ code: 'idempotency_in_progress' });
        expect(Number(retry.headers.get('retry-after'))).toBeGreaterThan(80_000);
        const other = await send({ ...services, idempotencyStore: kv }, '/v1/pointron/tasks/task:a', patchWith('gone-target', { label: 'Other' }));
        expect(other.status).toBe(422);
        expect(await other.json()).toMatchObject({ code: 'idempotency_key_reused' });
        expect(mutations).toHaveLength(1);
      });
    });

    it('frees the claim of an update whose target is gone, so the key answers 404 again rather than 409', async () => {
      const { values, store } = mapStore();
      const { services, mutations } = createPostgresLikeServices([], { idempotencyStore: store });
      const patch = patchWith('missing-target', { label: 'Renamed' });
      expect((await send(services, '/v1/pointron/tasks/task:a', patch)).status).toBe(404);
      expect([...values.values()].map((value) => (JSON.parse(value) as Row).state)).toEqual(['released']);
      expect((await send(services, '/v1/pointron/tasks/task:a', patch)).status).toBe(404);
      expect(mutations).toEqual([]);
    });

    it.each(stores)('answers a lapsed create with no stored record 409 with Retry-After and never writes, then frees the key its holder fails before committing, on $name', async ({ create }) => {
      await withClock(async (advance) => {
        const rows: Row[] = [];
        const { services, hold, mutations } = createPostgresLikeServices(rows, { idempotencyStore: create(), logError: () => undefined });
        const headers = { 'idempotency-key': 'lost-holder' };
        const body = JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 });
        const slow = holdNext(hold);
        const holder = send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
        await slow.reached;
        const attempts = mutations.length;
        // The holder outlives its lease without settling: nothing shows whether its write committed.
        advance(61_000);
        const lapsed = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
        expect(lapsed.status).toBe(409);
        expect(await lapsed.json()).toMatchObject({ code: 'idempotency_in_progress' });
        expect(Number(lapsed.headers.get('retry-after'))).toBeGreaterThan(80_000);
        // No mutation reached DataFn under the claim the retry does not hold.
        expect(mutations).toHaveLength(attempts);
        expect(rows.filter((row) => row.resource === 'task')).toEqual([]);
        // The holder's insert then fails before its transaction reached the
        // check that precedes COMMIT, so nothing committed and its key is freed.
        slow.finish(new Error('connection reset'));
        expect((await holder).status).toBe(500);
        const retry = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
        expect(retry.status).toBe(201);
        expect(retry.headers.get('idempotent-replayed')).toBeNull();
        expect(rows.filter((row) => row.resource === 'task')).toHaveLength(1);
      });
    });

    /** `kv` whose claim updates fail, so a holder commits and its settle never lands (a lost process or a store outage). */
    const unsettledStore = (kv: ConditionalKVStoreAdapter) => new Proxy(kv, {
      get: (target, name) => name === 'compareAndSet'
        ? async () => { throw new Error('store unavailable'); }
        : Reflect.get(target, name, target)
    });

    it.each([
      { name: 'left as this body wrote it', change: () => undefined },
      { name: 'edited', change: (stored: Row) => { stored.label = 'Renamed'; } },
      { name: 'trashed', change: (stored: Row) => { stored.trashedAt = 1_800_000_000_500; } },
      { name: 'hard-deleted', change: (stored: Row, rows: Row[]) => { rows.splice(rows.indexOf(stored), 1); } }
    ])('answers a lapsed create whose holder committed its record, $name, 409 with Retry-After, without reading it, replaying or writing', async ({ change }) => {
      await withClock(async (advance) => {
        const kv = mapStore().store;
        const rows: Row[] = [];
        const { services, mutations, queries, storedReads } = createPostgresLikeServices(rows, { logError: () => undefined });
        const init = { method: 'POST', headers: { 'idempotency-key': 'changed-create' }, body: JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 }) };
        // The holder commits, then its settle never lands.
        expect((await send({ ...services, idempotencyStore: unsettledStore(kv) }, '/v1/pointron/tasks', init)).status).toBe(201);
        const [stored] = rows.filter((row) => row.resource === 'task');
        change(stored, rows);
        advance(61_000);
        const reads = { queries: queries.length, storedReads: storedReads.length };
        // Only TIDY-687's receipts can show the stored record is this body's, so even a matching one never replays.
        const retry = await send({ ...services, idempotencyStore: kv }, '/v1/pointron/tasks', init);
        expect(retry.status).toBe(409);
        expect(retry.headers.get('idempotent-replayed')).toBeNull();
        expect(await retry.json()).toMatchObject({ code: 'idempotency_in_progress' });
        expect(Number(retry.headers.get('retry-after'))).toBeGreaterThan(80_000);
        expect({ queries: queries.length, storedReads: storedReads.length }).toEqual(reads);
        expect(mutations).toHaveLength(1);
      });
    });

    it.each(stores)('keeps a create bound to its body when its commit is acknowledged as failed, also once encryption is on, on $name', async ({ create }) => {
      const rows: Row[] = [];
      const { services, afterCommit, mutations } = createPostgresLikeServices(rows, { idempotencyStore: create(), logError: () => undefined });
      const init = { method: 'POST', headers: { 'idempotency-key': 'lost-commit-ack' }, body: JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 }) };
      afterCommit(async () => { throw new Error('connection lost before COMMIT was acknowledged'); });
      expect((await send(services, '/v1/pointron/tasks', init)).status).toBe(500);
      expect(rows.filter((row) => row.resource === 'task')).toHaveLength(1);
      rows.push({ resource: 'kv', id: 'kv:nucleum:e2ee', value: { version: 1, enabled: true, updatedAt: 1 } });
      const retry = await send(services, '/v1/pointron/tasks', init);
      expect(retry.status).toBe(201);
      expect(retry.headers.get('idempotent-replayed')).toBe('true');
      expect(await retry.json()).toMatchObject({ label: 'Once' });
      expect(mutations).toHaveLength(1);
    });

    it.each(stores)('keeps a create bound to its body when its commit acknowledgement fails after an edit, on $name', async ({ create }) => {
      const rows: Row[] = [];
      const { services, afterCommit, mutations } = createPostgresLikeServices(rows, { idempotencyStore: create(), logError: () => undefined });
      const headers = { 'idempotency-key': 'edited-before-ack' };
      afterCommit(async () => {
        // Another request renames the record before this write's acknowledgement is lost.
        const [stored] = rows.filter((row) => row.resource === 'task');
        stored.label = 'Renamed';
        throw new Error('connection lost before COMMIT was acknowledged');
      });
      const body = { label: 'Once', dateUnix: 1_700_000_000_000 };
      expect((await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body: JSON.stringify(body) })).status).toBe(500);
      // Storage no longer proves the body, but nothing proves a rollback either.
      const renamed = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body: JSON.stringify({ ...body, label: 'Renamed' }) });
      expect(renamed.status).toBe(422);
      expect(mutations).toHaveLength(1);
    });

    it.each(stores)('keeps a key bound when the holder answers a 4xx after an overlapping create wrote it, on $name', async ({ create }) => {
      const rows: Row[] = [];
      const { services, hold, mutations, stampCreatedAt } = createPostgresLikeServices(rows, { idempotencyStore: create(), logError: () => undefined });
      stampCreatedAt();
      const headers = { 'idempotency-key': 'overlap-then-rate-limited' };
      const body = JSON.stringify({ label: 'Once', isChecked: false, dateUnix: 1_700_000_000_000 });
      const slow = holdNext(hold);
      const holder = send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
      await slow.reached;
      // An overlapping request with the same body writes the record (the approved 201).
      const overlap = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
      expect(overlap.status).toBe(201);
      slow.finish(new DatafnExecutorError({ code: 'RATE_LIMITED', message: 'slow down' }, 429));
      expect((await holder).status).toBe(429);
      const attempts = mutations.length;
      // A body that only leaves out a defaulted field stores the same record, yet the key stays this body's.
      const other = await send(services, '/v1/pointron/tasks', {
        method: 'POST', headers, body: JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 })
      });
      expect(other.status).toBe(422);
      expect(await other.json()).toMatchObject({ code: 'idempotency_key_reused' });
      expect(mutations).toHaveLength(attempts);
      const again = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
      expect(again.status).toBe(201);
      expect(again.headers.get('idempotent-replayed')).toBe('true');
      expect(again.headers.get('location')).toBe(overlap.headers.get('location'));
    });

    it('keeps a key bound when the holder fails before reaching DataFn after an overlapping create wrote it', async () => {
      const rows: Row[] = [];
      const base = createPostgresLikeServices(rows, { idempotencyStore: mapStore().store, logError: () => undefined });
      base.stampCreatedAt();
      let release!: () => void;
      let held: Promise<void> | null = new Promise<void>((resolve) => { release = resolve; });
      let reached!: () => void;
      const reading = new Promise<void>((resolve) => { reached = resolve; });
      // The holder's encryption-setting read waits, then fails (a kv store outage).
      const services: InterfaceApiServices = { ...base.services, readStored: async (resource, id, namespace) => {
        if (id === 'kv:nucleum:e2ee' && held) {
          const wait = held;
          held = null;
          reached();
          await wait;
          throw new Error('kv store unavailable');
        }
        return base.services.readStored(resource, id, namespace);
      } };
      const headers = { 'idempotency-key': 'overlap-then-read-failure' };
      const body = JSON.stringify({ label: 'Once', isChecked: false, dateUnix: 1_700_000_000_000 });
      const holder = send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
      await reading;
      const overlap = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
      expect(overlap.status).toBe(201);
      release();
      expect((await holder).status).toBe(500);
      const attempts = base.mutations.length;
      const other = await send(services, '/v1/pointron/tasks', {
        method: 'POST', headers, body: JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 })
      });
      expect(other.status).toBe(422);
      expect(await other.json()).toMatchObject({ code: 'idempotency_key_reused' });
      expect(base.mutations).toHaveLength(attempts);
      const again = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
      expect(again.status).toBe(201);
      expect(again.headers.get('idempotent-replayed')).toBe('true');
      expect(again.headers.get('location')).toBe(overlap.headers.get('location'));
    });

    it('frees a key whose create DataFn refused, even on a record an older claim\'s body that set a defaulted field stored under it', async () => {
      await withClock(async (advance) => {
        const { values, store } = mapStore();
        const rows: Row[] = [];
        const { services, hold, stampCreatedAt } = createPostgresLikeServices(rows, { logError: () => undefined });
        stampCreatedAt();
        const headers = { 'idempotency-key': 'defaulted-field-after-retention' };
        const explicit = JSON.stringify({ label: 'Once', isChecked: false, dateUnix: 1_700_000_000_000 });
        // An older body stated the field's default and wrote the keyed record; its claim has since ended.
        expect((await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body: explicit })).status).toBe(201);
        advance(86_400_000 + 61_000);
        // A body that leaves the field out claims the key, and DataFn refuses its insert.
        const slow = holdNext(hold);
        const refused = send({ ...services, idempotencyStore: store }, '/v1/pointron/tasks', {
          method: 'POST', headers, body: JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 })
        });
        await slow.reached;
        slow.finish(new DatafnExecutorError({ code: 'RATE_LIMITED', message: 'slow down' }, 429));
        expect((await refused).status).toBe(429);
        // The record predates this claim, so the refused write never settles the key on it.
        expect(claimStates(values)).toEqual(['released']);
        const retry = await send({ ...services, idempotencyStore: store }, '/v1/pointron/tasks', { method: 'POST', headers, body: explicit });
        expect(retry.status).toBe(201);
        expect(retry.headers.get('idempotent-replayed')).toBe('true');
      });
    });

    it.each(stores)('frees a key whose create its own transaction rolled back, on $name', async ({ create }) => {
      const rows: Row[] = [];
      const base = createPostgresLikeServices(rows, { idempotencyStore: create(), logError: () => undefined });
      let failRead = true;
      const services = mapTransactionReads(base.services, (read) => async (resource, id, namespace) => {
        if (resource === 'task' && failRead) {
          failRead = false;
          throw new Error('read failed');
        }
        return read(resource, id, namespace);
      });
      const headers = { 'idempotency-key': 'rolled-back-create' };
      const body = { label: 'Once', dateUnix: 1_700_000_000_000 };
      expect((await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body: JSON.stringify(body) })).status).toBe(500);
      expect(rows.filter((row) => row.resource === 'task')).toEqual([]);
      // Nothing committed, so a corrected body may use the key straight away.
      const corrected = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body: JSON.stringify({ ...body, label: 'Corrected' }) });
      expect(corrected.status).toBe(201);
      expect(corrected.headers.get('idempotent-replayed')).toBeNull();
      expect(await corrected.json()).toMatchObject({ label: 'Corrected' });
    });

    /** The states of the claim records `values` holds. */
    const claimStates = (values: Map<string, string>) => [...values.values()].map((value) => (JSON.parse(value) as Row).state);

    it('frees a key whose create failed before reaching DataFn, so a retry writes it straight away', async () => {
      const { values, store } = mapStore();
      const rows: Row[] = [];
      const base = createPostgresLikeServices(rows, { idempotencyStore: store, logError: () => undefined });
      let failRead = true;
      const services: InterfaceApiServices = {
        ...base.services,
        readStored: async (resource, id, namespace) => {
          // The encryption setting's read fails once, before anything is dispatched.
          if (failRead && id === 'kv:nucleum:e2ee') {
            failRead = false;
            throw new Error('kv store unavailable');
          }
          return base.services.readStored(resource, id, namespace);
        }
      };
      const init = { method: 'POST', headers: { 'idempotency-key': 'failed-before-dispatch' }, body: JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 }) };
      expect((await send(services, '/v1/pointron/tasks', init)).status).toBe(500);
      expect(base.mutations).toEqual([]);
      expect(claimStates(values)).toEqual(['released']);
      const retry = await send(services, '/v1/pointron/tasks', init);
      expect(retry.status).toBe(201);
      expect(retry.headers.get('idempotent-replayed')).toBeNull();
      expect(rows.filter((row) => row.resource === 'task')).toHaveLength(1);
    });

    it('frees a key whose create DataFn answered with a failed result, so a retry writes it straight away', async () => {
      const { values, store } = mapStore();
      const rows: Row[] = [];
      const base = createPostgresLikeServices(rows, { idempotencyStore: store, logError: () => undefined });
      let fail = true;
      const services: InterfaceApiServices = {
        ...base.services,
        getSyncServer: async () => {
          const { executor } = await base.services.getSyncServer();
          // DataFn rolls its transaction back and reports the failed step: nothing was stored.
          const transact = async (payload: unknown, context?: unknown) => {
            if (!fail) return executor.transact(payload as never, context as never);
            fail = false;
            return { ok: false, results: [{ ok: false, errors: [{ code: 'INTERNAL', message: 'transaction rolled back' }] }] };
          };
          return { executor: { ...executor, transact } } as unknown as SyncServer;
        }
      };
      const init = { method: 'POST', headers: { 'idempotency-key': 'failed-result' }, body: JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 }) };
      expect((await send(services, '/v1/pointron/tasks', init)).status).toBe(500);
      expect(claimStates(values)).toEqual(['released']);
      const retry = await send(services, '/v1/pointron/tasks', init);
      expect(retry.status).toBe(201);
      expect(retry.headers.get('idempotent-replayed')).toBeNull();
      expect(rows.filter((row) => row.resource === 'task')).toHaveLength(1);
    });

    it('frees a key whose write transaction never opened, so a retry writes it straight away', async () => {
      const { values, store } = mapStore();
      const rows: Row[] = [];
      const base = createPostgresLikeServices(rows, { idempotencyStore: store, logError: () => undefined });
      let fail = true;
      const services: InterfaceApiServices = {
        ...base.services,
        inWriteTransaction: async (check, write) => {
          if (!fail) return base.services.inWriteTransaction(check, write);
          fail = false;
          // BEGIN fails, so nothing of the write runs.
          throw new Error('could not open a transaction');
        }
      };
      const init = { method: 'POST', headers: { 'idempotency-key': 'begin-failed' }, body: JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 }) };
      expect((await send(services, '/v1/pointron/tasks', init)).status).toBe(500);
      expect(claimStates(values)).toEqual(['released']);
      const retry = await send(services, '/v1/pointron/tasks', init);
      expect(retry.status).toBe(201);
      expect(retry.headers.get('idempotent-replayed')).toBeNull();
    });

    it('settles a key whose create DataFn committed before the request failed, so a retry replays it', async () => {
      const { values, store } = mapStore();
      const rows: Row[] = [];
      const base = createPostgresLikeServices(rows, { idempotencyStore: store, logError: () => undefined });
      // DataFn commits the write outside the account's checked transaction, and reports it committed.
      const services: InterfaceApiServices = { ...base.services, inWriteTransaction: (_check, write) => write() };
      const init = { method: 'POST', headers: { 'idempotency-key': 'committed-then-failed' }, body: JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 }) };
      expect((await send(services, '/v1/pointron/tasks', init)).status).toBe(500);
      expect(claimStates(values)).toEqual(['completed']);
      const retry = await send(base.services, '/v1/pointron/tasks', init);
      expect(retry.status).toBe(201);
      expect(retry.headers.get('idempotent-replayed')).toBe('true');
      expect(base.mutations).toHaveLength(1);
    });

    it('keeps a create bound when its lost commit acknowledgement is answered by a reference check, so a changed body never writes', async () => {
      const { values, store } = mapStore();
      const rows: Row[] = [{ resource: 'objective', id: 'objective:g', label: 'Goal' }];
      const { services, afterCommit, mutations } = createPostgresLikeServices(rows, { idempotencyStore: store, logError: () => undefined });
      const headers = { 'idempotency-key': 'commit-lost-then-reference-gone' };
      const body = { label: 'Once', dateUnix: 1_700_000_000_000, objectiveId: 'objective:g' };
      afterCommit(async () => {
        // Another request removes the objective and renames the task before this write's acknowledgement is lost.
        rows.splice(rows.findIndex((row) => row.id === 'objective:g'), 1);
        const [stored] = rows.filter((row) => row.resource === 'task');
        stored.label = 'Renamed';
        // As DataFn reports a lost COMMIT acknowledgement.
        throw new DatafnExecutorError({ code: 'INTERNAL', message: 'connection lost before COMMIT was acknowledged' }, 500);
      });
      const failed = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body: JSON.stringify(body) });
      expect(failed.status).toBe(422);
      expect(claimStates(values)).toEqual(['pending']);
      const changed = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body: JSON.stringify({ label: 'Changed', dateUnix: 1_700_000_000_000 }) });
      expect(changed.status).toBe(422);
      expect(await changed.json()).toMatchObject({ code: 'idempotency_key_reused' });
      expect(mutations).toHaveLength(1);
    });

    it('never settles a key refused before reaching DataFn on a record another body stored under it', async () => {
      const { values, store } = mapStore();
      const rows: Row[] = [];
      const { services, mutations } = createPostgresLikeServices(rows, { logError: () => undefined });
      const headers = { 'idempotency-key': 'reused-after-retention' };
      const superset = JSON.stringify({ label: 'Once', estimated: 30, dateUnix: 1_700_000_000_000 });
      // Another body wrote the keyed record once, and its claim has since ended.
      const first = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body: superset });
      expect(first.status, await first.clone().text()).toBe(201);
      rows.push({ resource: 'kv', id: 'kv:nucleum:e2ee', value: { version: 1, enabled: true, updatedAt: 1 } });
      const subset = await send({ ...services, idempotencyStore: store }, '/v1/pointron/tasks', {
        method: 'POST', headers, body: JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 })
      });
      expect(subset.status).toBe(409);
      expect(await subset.json()).toMatchObject({ code: 'end_to_end_encrypted' });
      // The refusal is this request's own answer: the key is freed, not bound to the subset body.
      expect(claimStates(values)).toEqual(['released']);
      expect(mutations).toHaveLength(1);
    });

    it.each([
      { method: 'POST', path: '/v1/pointron/tasks', key: 'settled-create', body: { label: 'Once', dateUnix: 1_700_000_000_000 }, status: 201 },
      { method: 'PATCH', path: '/v1/pointron/tasks/task:a', key: 'settled-update', body: { label: 'Renamed' }, status: 200 }
    ])('replays a settled $method without touching the search index', async ({ method, path, key, body, status }) => {
      const updates: Row[] = [];
      const { services, mutations } = createPostgresLikeServices([task('task:a', null)], {
        idempotencyStore: mapStore().store,
        getSearchIndex: () => ({ provider: { updateIndices: async (update: Row) => { updates.push(update); } } }) as unknown as ReturnType<NonNullable<InterfaceApiServices['getSearchIndex']>>
      });
      const init = { method, headers: { 'idempotency-key': key }, body: JSON.stringify(body) };
      expect((await send(services, path, init)).status).toBe(status);
      const written = updates.length;
      const retry = await send(services, path, init);
      expect(retry.status).toBe(status);
      expect(retry.headers.get('idempotent-replayed')).toBe('true');
      // As before ApiFn: a replay never writes a plaintext document an encryption change could strand.
      expect(updates).toHaveLength(written);
      expect(mutations).toHaveLength(1);
    });

    /** A search index that fails until `up` is set, recording the documents it upserts. */
    function flakyIndex() {
      const state = { up: false, upserts: [] as Row[], updates: 0 };
      const getSearchIndex = () => ({ provider: { updateIndices: async (update: { records: Row[]; operation: string }) => {
        state.updates += 1;
        if (!state.up) throw new Error('search provider unavailable');
        if (update.operation === 'upsert') state.upserts.push(...update.records);
      } } }) as unknown as ReturnType<NonNullable<InterfaceApiServices['getSearchIndex']>>;
      return { state, getSearchIndex };
    }

    /** `services` whose DataFn answers an insert whose mutation id already committed as its replay record does: ok, deduped, storing nothing. */
    function withMutationReplay(services: InterfaceApiServices): InterfaceApiServices {
      const committed = new Set<string>();
      return {
        ...services,
        getSyncServer: async () => {
          const { executor } = await services.getSyncServer();
          const transact = async (payload: { steps: { mutation: Row }[] }, context?: unknown) => {
            const [{ mutation }] = payload.steps;
            const replayed = committed.has(String(mutation.mutationId));
            const steps = replayed ? [{ mutation: { ...mutation, operation: 'update', record: {} } }] : payload.steps;
            const result = await executor.transact({ ...payload, steps }, context as never) as { ok: boolean; results: Row[] };
            if (result.ok) committed.add(String(mutation.mutationId));
            return replayed ? { ...result, results: [{ ...result.results[0], deduped: true }] } : result;
          };
          return { executor: { ...executor, transact } } as unknown as SyncServer;
        }
      };
    }

    const createInit = (key: string) => ({ method: 'POST', headers: { 'idempotency-key': key }, body: JSON.stringify({ label: 'Once', dateUnix: 1_700_000_000_000 }) });

    it('brings the search index up to a create DataFn dedupes by its mutation id', async () => {
      const { state, getSearchIndex } = flakyIndex();
      const base = createPostgresLikeServices([], { logError: () => undefined, getSearchIndex });
      const services = withMutationReplay(base.services);
      // Written without a claim (as an overlapping create is), and not indexed.
      const first = await send(services, '/v1/pointron/tasks', createInit('unindexed-deduped'));
      expect(first.status).toBe(201);
      const { id } = await first.json() as Row;
      state.up = true;
      const retry = await send(services, '/v1/pointron/tasks', createInit('unindexed-deduped'));
      expect(retry.status).toBe(201);
      expect(retry.headers.get('idempotent-replayed')).toBe('true');
      expect(retry.headers.get('location')).toBe(first.headers.get('location'));
      expect(state.upserts).toEqual([expect.objectContaining({ id, label: 'Once' })]);
    });

    it('brings the search index up to a create whose lost commit acknowledgement settles its key', async () => {
      const { values, store } = mapStore();
      const { state, getSearchIndex } = flakyIndex();
      state.up = true;
      const { services, afterCommit, mutations } = createPostgresLikeServices([], { idempotencyStore: store, logError: () => undefined, getSearchIndex });
      afterCommit(async () => { throw new Error('connection lost before COMMIT was acknowledged'); });
      expect((await send(services, '/v1/pointron/tasks', createInit('lost-ack-indexed'))).status).toBe(500);
      expect(claimStates(values)).toEqual(['completed']);
      expect(state.upserts).toEqual([expect.objectContaining({ label: 'Once' })]);
      const retry = await send(services, '/v1/pointron/tasks', createInit('lost-ack-indexed'));
      expect(retry.headers.get('idempotent-replayed')).toBe('true');
      expect(mutations).toHaveLength(1);
    });

    it('replays a keyed create through its id conflict without touching the search index, as before ApiFn', async () => {
      const { state, getSearchIndex } = flakyIndex();
      state.up = true;
      const { services } = createPostgresLikeServices([], { logError: () => undefined, getSearchIndex });
      // Written and indexed with no claim store.
      expect((await send(services, '/v1/pointron/tasks', createInit('conflict-replay'))).status).toBe(201);
      const updates = state.updates;
      const retry = await send({ ...services, idempotencyStore: mapStore().store }, '/v1/pointron/tasks', createInit('conflict-replay'));
      expect(retry.status).toBe(201);
      expect(retry.headers.get('idempotent-replayed')).toBe('true');
      expect(state.updates).toBe(updates);
    });

    it.each(stores)('keeps a newer claim when a holder whose claim expired fails, on $name', async ({ create }) => {
      await withClock(async (advance) => {
        const { services, mutations, hold } = createPostgresLikeServices([task('task:a', null)], {
          idempotencyStore: create(), logError: () => undefined
        });
        const patch = patchWith('stale-release', { label: 'Renamed' });
        const stale = holdNext(hold);
        const first = send(services, '/v1/pointron/tasks/task:a', patch);
        await stale.reached;
        // Past the claim's retention the key is free, and a newer request claims it.
        advance(86_400_000 + 1_000);
        const newer = holdNext(hold);
        const second = send(services, '/v1/pointron/tasks/task:a', patch);
        await newer.reached;
        // The stale holder's write fails: its release must not free the newer claim.
        stale.finish(new DatafnExecutorError({ code: 'INTERNAL', message: 'database unavailable' }, 500));
        expect((await first).status).toBe(500);
        const overlapping = await send(services, '/v1/pointron/tasks/task:a', patch);
        expect(overlapping.status).toBe(409);
        expect(await overlapping.json()).toMatchObject({ code: 'idempotency_in_progress' });
        newer.finish();
        expect((await second).status).toBe(200);
        const replay = await send(services, '/v1/pointron/tasks/task:a', patch);
        expect(replay.headers.get('idempotent-replayed')).toBe('true');
        expect(mutations.filter((mutation) => mutation.operation === 'merge')).toHaveLength(2);
      });
    });

    it.each(stores)('claims a key for any JSON the route accepts, however deeply nested, on $name', async ({ create }) => {
      const { services } = createPostgresLikeServices([], { idempotencyStore: create() });
      let value: unknown = 1;
      for (let depth = 0; depth < 300; depth += 1) value = [value];
      const init = {
        method: 'POST',
        headers: { 'idempotency-key': 'deep-value' },
        body: JSON.stringify({ label: 'Nested', event: 'focus', startUnix: 1_700_000_000_000, value })
      };
      const created = await send(services, '/v1/pointron/events', init);
      expect(created.status, await created.clone().text()).toBe(201);
      const retry = await send(services, '/v1/pointron/events', init);
      expect(retry.status).toBe(201);
      expect(retry.headers.get('idempotent-replayed')).toBe('true');
    });

    it('settles a key with the write\'s status only, never the record it stored', async () => {
      const { values, store } = mapStore();
      const { services } = createPostgresLikeServices([], { idempotencyStore: store });
      const body = JSON.stringify({ label: 'Private label', dateUnix: 1_700_000_000_000 });
      const headers = { 'idempotency-key': 'status-only' };
      const created = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
      expect(created.status).toBe(201);
      const claims = [...values.values()].map((value) => JSON.parse(value) as Row);
      expect(claims).toEqual([expect.objectContaining({ state: 'completed', recovery: 'none', response: { status: 201, headers: {} } })]);
      expect(JSON.stringify(claims)).not.toContain('Private label');
      const retry = await send(services, '/v1/pointron/tasks', { method: 'POST', headers, body });
      expect(retry.status).toBe(201);
      expect(retry.headers.get('idempotent-replayed')).toBe('true');
      expect(await retry.json()).toEqual(await created.json());
    });
  });

  it('logs a DataFn failure it answers with a 500', async () => {
    const logError = vi.fn();
    const { services } = createPostgresLikeServices([], {
      logError,
      getSyncServer: async () => ({
        executor: {
          query: async () => {
            throw new DatafnExecutorError({ code: 'INTERNAL', message: 'database unavailable' }, 500);
          }
        }
      }) as unknown as SyncServer
    });
    const response = await send(services, '/v1/pointron/tasks');
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('database unavailable');
    expect(logError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: 'INTERNAL' }));
    expect(JSON.stringify(logError.mock.calls)).not.toContain('database unavailable');
  });

  describe('DataFn failures', () => {
    const internal = () => new DatafnExecutorError({ code: 'INTERNAL', message: 'Transaction failed: example internal detail' }, 400);
    const invalid = () => new DatafnExecutorError({ code: 'DFQL_INVALID', message: 'example invalid input' }, 400);

    /** Services whose executor throws `error` from every transact and query call. */
    function failing(error: () => DatafnExecutorError) {
      const logError = vi.fn();
      const base = createPostgresLikeServices([task('task:a', null)], { logError });
      const services: InterfaceApiServices = {
        ...base.services,
        getSyncServer: async () => ({
          executor: {
            query: async () => { throw error(); },
            transact: async () => { throw error(); }
          }
        }) as unknown as SyncServer
      };
      return { services, logError };
    }

    /** Lets the PATCH existence check read the row, then fails the write. */
    function failingWrite(error: () => DatafnExecutorError) {
      const logError = vi.fn();
      const base = createPostgresLikeServices([task('task:a', null)], { logError });
      const services: InterfaceApiServices = {
        ...base.services,
        getSyncServer: async () => {
          const executor = (await base.services.getSyncServer()).executor;
          return { executor: { query: executor.query, transact: async () => { throw error(); } } } as unknown as SyncServer;
        }
      };
      return { services, logError };
    }

    const writes = [
      { method: 'POST', path: '/v1/pointron/tasks', body: { label: 'Created', dateUnix: 900 } },
      { method: 'PATCH', path: '/v1/pointron/tasks/task:a', body: { label: 'Renamed' } }
    ];

    it.each(writes)('answers an internal DataFn failure sent as a 400 on $method with a logged 500', async (write) => {
      const { services, logError } = failingWrite(internal);
      const response = await send(services, write.path, { method: write.method, body: JSON.stringify(write.body) });
      expect(response.status).toBe(500);
      expect(response.headers.get('content-type')).toContain('application/problem+json');
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({ status: 500, code: 'internal' });
      expect(text).not.toContain('example internal detail');
      expect(logError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: 'INTERNAL' }));
      expect(JSON.stringify(logError.mock.calls)).not.toContain('example internal detail');
    });

    it('answers an internal DataFn failure sent as a 400 on a list with a logged 500', async () => {
      const { services, logError } = failing(internal);
      const response = await send(services, '/v1/pointron/tasks');
      expect(response.status).toBe(500);
      expect(response.headers.get('content-type')).toContain('application/problem+json');
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({ status: 500, code: 'internal' });
      expect(text).not.toContain('example internal detail');
      expect(logError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: 'INTERNAL' }));
      expect(JSON.stringify(logError.mock.calls)).not.toContain('example internal detail');
    });

    it.each(writes)('keeps a DataFn input error on $method a 422', async (write) => {
      const { services } = failingWrite(invalid);
      const response = await send(services, write.path, { method: write.method, body: JSON.stringify(write.body) });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ code: 'validation_failed' });
    });

    it('keeps a DataFn input error on a read a 400', async () => {
      const { services } = failing(invalid);
      const response = await send(services, '/v1/pointron/tasks');
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'invalid_request' });
    });
  });

  describe('write readback', () => {
    const writes = [
      { method: 'POST', path: '/v1/pointron/tasks', status: 201, body: { label: 'Created', dateUnix: 900 } },
      { method: 'PATCH', path: '/v1/pointron/tasks/task:a', status: 200, body: { label: 'Renamed' } }
    ];

    it.each(writes)('answers a $method with the committed row read back by its id alone', async (write) => {
      const rows = [task('task:a', null)];
      const transacts: unknown[] = [];
      const base = createPostgresLikeServices(rows);
      const executor = (await base.services.getSyncServer()).executor;
      const services: InterfaceApiServices = {
        ...base.services,
        getSyncServer: async () => ({
          executor: { ...executor, transact: (payload: unknown) => { transacts.push(payload); return executor.transact(payload); } }
        }) as unknown as SyncServer
      };
      const response = await send(services, write.path, { method: write.method, body: JSON.stringify(write.body) });
      const record = await response.json() as Row;
      expect(response.status, JSON.stringify(record)).toBe(write.status);
      // One mutation step: a transact query step would load the whole resource.
      expect(transacts).toEqual([{ steps: [{ mutation: expect.objectContaining({ id: record.id }) }] }]);
      const namespace = resolveAccountUserNamespace('user-1');
      expect(base.storedReads).toContainEqual({ resource: 'task', id: record.id, namespace });
      expect(base.storedReads.filter((read) => read.resource === 'task')).toHaveLength(1);
      // updatedAt is set by storage, so the answer is the committed row.
      const stored = rows.find((row) => row.id === record.id) as Row;
      expect(record).toMatchObject({ ...write.body, updatedAt: stored.updatedAt });
    });

    it.each(writes)('rolls a $method back and answers a logged 500 when its in-transaction readback fails', async (write) => {
      const logError = vi.fn();
      const updateIndices = vi.fn(async () => undefined);
      const rows = [task('task:a', null)];
      const before = structuredClone(rows);
      const base = createPostgresLikeServices(rows, { logError, getSearchIndex: () => ({ provider: { updateIndices } }) });
      const services = mapTransactionReads(base.services, (read) => async (resource, id, namespace) => {
        if (resource === 'task') throw Object.assign(new Error('read failed near sentinel-note-body'), { code: '57014' });
        return read(resource, id, namespace);
      });
      const response = await send(services, write.path, { method: write.method, body: JSON.stringify(write.body) });
      expect(response.status).toBe(500);
      expect(base.mutations).toHaveLength(1);
      expect(rows).toEqual(before);
      expect(updateIndices).not.toHaveBeenCalled();
      expect(logError).toHaveBeenCalledWith(expect.any(String), { name: 'Error', code: '57014' });
      expect(JSON.stringify(logError.mock.calls)).not.toContain('sentinel-note-body');
    });

    it.each(writes)('answers 404 and indexes nothing when the $method row is not visible in its transaction', async (write) => {
      const updateIndices = vi.fn(async () => undefined);
      const base = createPostgresLikeServices([task('task:a', null)], { getSearchIndex: () => ({ provider: { updateIndices } }) });
      // As a trash that a readback in the same transaction sees.
      const services = mapTransactionReads(base.services, (read) => async (resource, id, namespace) => {
        const row = await read(resource, id, namespace);
        return row && resource === 'task' ? { ...row, trashedAt: 1 } : row;
      });
      const response = await send(services, write.path, { method: write.method, body: JSON.stringify(write.body) });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: 'not_found' });
      expect(updateIndices).not.toHaveBeenCalled();
    });

    it('answers and indexes each of two interleaved updates with its own committed revision', async () => {
      const updateIndices = vi.fn(async (_: { records: Row[] }) => undefined);
      const rows = [task('task:a', null)];
      const base = createPostgresLikeServices(rows, { getSearchIndex: () => ({ provider: { updateIndices } }) });
      let second: Row | undefined;
      let secondRevision: Row | undefined;
      // The second update commits after the first commits and before the first answers.
      base.afterCommit(async () => {
        const response = await send(base.services, '/v1/pointron/tasks/task:a', {
          method: 'PATCH', body: JSON.stringify({ label: 'Second', dateUnix: 1000 })
        });
        second = { status: response.status, ...await response.json() as Row };
        secondRevision = structuredClone(rows[0]);
      });
      const first = await send(base.services, '/v1/pointron/tasks/task:a', {
        method: 'PATCH', body: JSON.stringify({ label: 'First' })
      });
      const record = await first.json() as Row;
      expect(first.status, JSON.stringify(record)).toBe(200);
      expect(record).toMatchObject({ label: 'First', minutes: 25 });
      expect(record.dateUnix ?? null).toBeNull();
      expect(second).toMatchObject({ status: 200, label: 'Second', dateUnix: 1000, updatedAt: secondRevision?.updatedAt });
      expect(record.updatedAt).toBeLessThan(Number(second?.updatedAt));
      // Each write indexes the revision it committed (ordering between writers is TIDY-592's).
      const indexed = updateIndices.mock.calls.map(([update]) => update.records[0]);
      expect(indexed).toHaveLength(2);
      expect(indexed).toContainEqual(expect.objectContaining({ id: 'task:a', label: 'First', updatedAt: record.updatedAt }));
      expect(indexed.find((doc) => doc.label === 'First')?.dateUnix ?? null).toBeNull();
      expect(indexed).toContainEqual(expect.objectContaining({ id: 'task:a', label: 'Second', dateUnix: 1000, updatedAt: second?.updatedAt }));
    });

    it('answers a create as a DataFn read does, leaving out unset non-nullable columns stored as null', async () => {
      const base = createPostgresLikeServices([]);
      const services = mapTransactionReads(base.services, (read) => async (resource, id, namespace) => {
        const row = await read(resource, id, namespace);
        // PostgreSQL returns every column, unset ones as null.
        return row && resource === 'task' ? { minutes: null, completedAtUnix: null, ...row } : row;
      });
      const response = await send(services, '/v1/pointron/tasks', {
        method: 'POST', body: JSON.stringify({ label: 'No minutes', dateUnix: 900 })
      });
      const record = await response.json() as Row;
      expect(response.status, JSON.stringify(record)).toBe(201);
      expect(record).not.toHaveProperty('minutes');
      // A nullable field keeps its null.
      expect(record).toHaveProperty('completedAtUnix', null);
    });

    it('logs no stored content when a write fails inside DataFn', async () => {
      const logError = vi.fn();
      const base = createPostgresLikeServices([], { logError });
      const executor = (await base.services.getSyncServer()).executor;
      const services: InterfaceApiServices = {
        ...base.services,
        getSyncServer: async () => ({
          executor: {
            ...executor,
            transact: async () => ({
              ok: false,
              results: [{ ok: false, errors: [{ code: 'INTERNAL', message: 'insert failed: params sentinel-note-body', path: '$' }] }]
            })
          }
        }) as unknown as SyncServer
      };
      const response = await send(services, '/v1/pointron/tasks', {
        method: 'POST', body: JSON.stringify({ label: 'sentinel-note-body', dateUnix: 900 })
      });
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain('sentinel-note-body');
      expect(logError).toHaveBeenCalledWith(expect.any(String), { code: 'INTERNAL', status: undefined });
      expect(JSON.stringify(logError.mock.calls)).not.toContain('sentinel-note-body');
    });
  });

  describe('end-to-end encrypted accounts', () => {
    const settingsRow = (value: unknown): Row => ({ resource: 'kv', id: 'kv:nucleum:e2ee', value });
    const writes = [
      { method: 'POST', path: '/v1/pointron/tasks', body: { label: 'Plaintext', dateUnix: 900 } },
      { method: 'PATCH', path: '/v1/pointron/tasks/task:a', body: { label: 'Plaintext' } }
    ];
    const enabled = [
      { form: 'an object', value: { version: 1, enabled: true, keyRef: 'example-key-ref', updatedAt: 1 } },
      { form: 'JSON text', value: JSON.stringify({ version: 1, enabled: true, updatedAt: 1 }) }
    ];

    it.each(writes.flatMap((write) => enabled.map((setting) => ({ ...write, ...setting }))))(
      'refuses a $method before storing or indexing anything when the setting is $form', async (write) => {
        const encrypted = { ...task('task:a', null), label: 'example-ciphertext' };
        const rows = [encrypted, settingsRow(write.value)];
        const before = structuredClone(rows);
        const updateIndices = vi.fn(async () => undefined);
        const { services, mutations } = createPostgresLikeServices(rows, {
          idempotencyStore: createMemoryRuntimeStores().atomicKv,
          getSearchIndex: () => ({ provider: { updateIndices } })
        });
        const response = await send(services, write.path, {
          method: write.method, headers: { 'idempotency-key': 'encrypted-write' }, body: JSON.stringify(write.body)
        });
        expect(response.status).toBe(409);
        expect(response.headers.get('content-type')).toContain('application/problem+json');
        expect(await response.json()).toMatchObject({ status: 409, code: 'end_to_end_encrypted' });
        expect(mutations).toEqual([]);
        expect(updateIndices).not.toHaveBeenCalled();
        expect(rows).toEqual(before);
      });

    it.each(writes.flatMap((write) => [
      { ...write, start: 'no settings row' },
      { ...write, start: 'a settings row with encryption off' }
    ]))('rolls a $method back when encryption turns on after the route check and before the commit, from $start', async (write) => {
      const encrypted = { ...task('task:a', null), label: 'example-ciphertext' };
      const rows: Row[] = write.start === 'no settings row'
        ? [encrypted]
        : [encrypted, settingsRow({ version: 1, enabled: false, updatedAt: 1 })];
      const updateIndices = vi.fn(async () => undefined);
      const { services, mutations, hold } = createPostgresLikeServices(rows, {
        getSearchIndex: () => ({ provider: { updateIndices } })
      });
      let enabledAt: Row[] | undefined;
      // Another device turns encryption on while this write's transaction runs.
      hold(async () => {
        hold(null);
        rows.splice(0, rows.length, ...rows.filter((row) => row.resource !== 'kv'),
          settingsRow({ version: 1, enabled: true, updatedAt: 2 }));
        enabledAt = structuredClone(rows);
      });
      const response = await send(services, write.path, { method: write.method, body: JSON.stringify(write.body) });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'end_to_end_encrypted' });
      expect(mutations).toHaveLength(1);
      expect(rows).toEqual(enabledAt);
      expect(rows.some((row) => row.label === 'Plaintext')).toBe(false);
      expect(updateIndices).not.toHaveBeenCalled();
    });

    it.each(writes)('writes a $method when encryption is off', async (write) => {
      const rows = [task('task:a', null), settingsRow({ version: 1, enabled: false, updatedAt: 1 })];
      const { services, storedReads } = createPostgresLikeServices(rows);
      const response = await send(services, write.path, { method: write.method, body: JSON.stringify(write.body) });
      expect(response.status).toBeLessThan(300);
      expect(storedReads).toContainEqual({ resource: 'kv', id: 'kv:nucleum:e2ee', namespace: resolveAccountUserNamespace('user-1') });
    });

    it.each(writes)('replays a finished keyed $method after encryption is turned on, and refuses a new one', async (write) => {
      const rows = [task('task:a', null)];
      const { services, mutations } = createPostgresLikeServices(rows, {
        idempotencyStore: createMemoryRuntimeStores().atomicKv
      });
      const init = { method: write.method, headers: { 'idempotency-key': 'before-encryption' }, body: JSON.stringify(write.body) };
      const first = await send(services, write.path, init);
      expect(first.status).toBeLessThan(300);
      rows.push(settingsRow({ version: 1, enabled: true, updatedAt: 1 }));
      const retry = await send(services, write.path, init);
      expect(retry.status).toBe(first.status);
      expect(retry.headers.get('idempotent-replayed')).toBe('true');
      expect(retry.headers.get('location')).toBe(first.headers.get('location'));
      const fresh = await send(services, write.path, { ...init, headers: { 'idempotency-key': 'after-encryption' } });
      expect(fresh.status).toBe(409);
      expect(await fresh.json()).toMatchObject({ code: 'end_to_end_encrypted' });
      expect(mutations).toHaveLength(1);
    });

    it('answers a 500 and writes nothing when the setting cannot be read', async () => {
      const { services, mutations } = createPostgresLikeServices([], {
        logError: () => undefined,
        readStored: async () => { throw new Error('storage unavailable'); }
      });
      const response = await send(services, '/v1/pointron/tasks', {
        method: 'POST', body: JSON.stringify({ label: 'Plaintext', dateUnix: 900 })
      });
      expect(response.status).toBe(500);
      expect(mutations).toEqual([]);
    });
  });
});
