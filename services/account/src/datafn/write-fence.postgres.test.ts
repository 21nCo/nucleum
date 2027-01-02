import { fileURLToPath } from 'node:url';
import type { Adapter, TransactionAdapter } from '@superfunctions/db';
import type { FileFn } from '@filefn/server';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNodeSyncDatabase } from '../db/datafn-node.js';
import { startDisposablePostgres, type DisposablePostgres } from '../testing/disposable-postgres.js';
import {
  fileTestMutation,
  fileTestSession,
  insertTestFile,
  postAs,
  startFileDeletionServer
} from '../testing/file-deletion-server.js';
import { createFileDeletionCascade } from './file-deletions.js';
import { resolveAccountUserNamespace } from './namespace.js';
import { createSyncServer, type SyncServer } from './server.js';

const RUNS = 20;
const WAIT_ATTEMPTS = 2_000;
const runs = Array.from({ length: RUNS }, (_, index) => index + 1);

type Database = ReturnType<typeof createNodeSyncDatabase>;
type Route = Parameters<typeof postAs>[2];
type Body = { result: { ok: boolean; deduped?: boolean; results?: { ok: boolean; deduped?: boolean }[] } };

/** A transaction that has done its work and is kept from committing. */
interface Hold {
  reached: Promise<TransactionAdapter>;
  release(): void;
}

let postgres: DisposablePostgres;
let databases: Database[];
let servers: SyncServer[];
let observer: Database;
let holdNext: () => Hold;

/** Lets a test keep the next transaction of `database` open after its last statement. */
function withHolds(database: Adapter) {
  let armed: ((trx: TransactionAdapter) => Promise<void>) | undefined;
  const held = new Proxy(database, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (property !== 'transaction') return typeof value === 'function' ? value.bind(target) : value;
      return <R>(callback: (trx: TransactionAdapter) => Promise<R>, options?: Parameters<Adapter['transaction']>[1]) => {
        const wait = armed;
        armed = undefined;
        return target.transaction(async (trx) => {
          const result = await callback(trx);
          await wait?.(trx);
          return result;
        }, options);
      };
    }
  });
  const hold = (): Hold => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const reached = new Promise<TransactionAdapter>((resolve) => {
      armed = (trx) => {
        resolve(trx);
        return released;
      };
    });
    return { reached, release };
  };
  return { held, hold };
}

function startRequestModeServer(database: Adapter): Promise<SyncServer> {
  const authenticate = (request: Request) => fileTestSession(request.headers.get('x-test-actor') ?? '');
  return createSyncServer({
    auth: { authenticate, authorizeMutation: async (request) => authenticate(request) },
    database,
    rateLimit: false,
    regionId: 'test',
    fileDeletions: createFileDeletionCascade({
      database,
      getFileFn: async (): Promise<FileFn> => { throw new Error('FileFn is not reachable in this test'); }
    })
  });
}

const query = (statement: string) => observer.adapter.rawSql!.query(statement);

/** Resolves once PostgreSQL itself reports `count` sessions waiting for a lock. */
async function untilWaiting(count: number, attempts = WAIT_ATTEMPTS): Promise<void> {
  const [row] = await query(`
    SELECT count(*)::int AS waiting FROM pg_stat_activity
    WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
  `);
  if (row.waiting === count) return;
  if (attempts === 0) throw new Error(`${String(row.waiting)} sessions wait for a lock, not ${count}`);
  return untilWaiting(count, attempts - 1);
}

const rowCount = async (table: string, filter: string) =>
  Number((await query(`SELECT count(*)::int AS rows FROM "${table}" WHERE ${filter}`))[0].rows);

async function post(server: SyncServer, actor: string, route: Route, body: unknown) {
  const response = await postAs(server, actor, route, body);
  return (await response.json() as Body).result;
}

/** The changes of one note, as an open page and a second window send them. */
function noteChanges(id: string) {
  const change = (mutationId: string, operation: string, record: Record<string, unknown>, target = id) => ({
    resource: 'node', version: 1, operation, id: target, record, clientId: `page-${id}`, mutationId
  });
  const edit = change('edit', 'merge', { text: 'older edit', mdChildOrder: ['older'] });
  const paste = change('paste', 'merge', { text: 'paste' });
  const block = change('block', 'insert', { contentType: 'text', text: 'new block' }, `${id}-block`);
  const transact = (...changes: unknown[]) => ({ atomic: true, steps: changes.map((mutation) => ({ mutation })) });
  return {
    created: change('created', 'insert', { contentType: 'text', text: 'start', mdChildOrder: ['start'] }),
    edit,
    block,
    window: change('window', 'merge', { text: 'second window', mdChildOrder: ['window'] }),
    closing: transact(edit, paste),
    closingWithBlock: transact(block, paste)
  };
}

beforeAll(async () => {
  postgres = await startDisposablePostgres();
  for (const migration of readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL('../../drizzle/datafn', import.meta.url))
  })) postgres.sql('postgres', migration.sql.join('\n'));
  const isolation = process.env.TEST_TRANSACTION_ISOLATION;
  if (isolation) postgres.sql('postgres', `ALTER DATABASE postgres SET default_transaction_isolation = '${isolation}'`);
  databases = [0, 1, 2, 3].map(() => createNodeSyncDatabase(postgres.url('postgres')));
  observer = databases[3];
  const { held, hold } = withHolds(databases[0].adapter);
  holdNext = hold;
  servers = [await startRequestModeServer(held), await startRequestModeServer(databases[1].adapter), await startRequestModeServer(databases[2].adapter)];
}, 120_000);

afterAll(async () => {
  await Promise.allSettled(servers?.map((server) => server.close()) ?? []);
  await Promise.allSettled(databases?.map((database) => database.close()) ?? []);
  postgres?.stop();
});

describe('overlapping saves of one account', () => {
  type Changes = ReturnType<typeof noteChanges>;
  type Request = (changes: Changes) => [Route, unknown];
  const edit: Request = (changes) => ['mutation', changes.edit];
  const window: Request = (changes) => ['mutation', changes.window];
  const closing: Request = (changes) => ['transact', changes.closing];
  const block: Request = (changes) => ['mutation', changes.block];
  const closingWithBlock: Request = (changes) => ['transact', changes.closingWithBlock];

  /** A race without `text` has two waiting saves that differ in it: PostgreSQL may let either go first, so both orders are right. */
  const eitherOrder = [['paste', 'second window'], ['second window', 'paste']].map((saves) => ['start', 'older edit', ...saves]);
  const races: { name: string; held: Request; then: Request[]; together?: boolean; text?: string; order: string; changes: number; blocks: number }[] = [
    { name: 'older edit first, second window between', held: edit, then: [window, closing], order: 'window', changes: 4, blocks: 0 },
    { name: 'older edit last, second window between', held: closing, then: [window, edit], text: 'second window', order: 'window', changes: 4, blocks: 0 },
    { name: 'both at once, second window between', held: window, then: [edit, closing], together: true, text: 'paste', order: 'older', changes: 4, blocks: 0 },
    { name: 'case A: paste first, the older edit meanwhile', held: closing, then: [edit], text: 'paste', order: 'older', changes: 3, blocks: 0 },
    { name: 'case B: a new block repeated before its receipt', held: block, then: [closingWithBlock], text: 'paste', order: 'start', changes: 2, blocks: 1 }
  ];

  describe.each(races)('$name', ({ name, held, then, together, text, order, changes: expectedChanges, blocks }) => {
    it.each(runs)('run %i', async (run) => {
      const actor = `test-race-${name.replace(/\W+/g, '-')}-${run}`;
      const id = `node:${actor}`;
      const changes = noteChanges(id);
      expect(await post(servers[1], actor, 'mutation', changes.created)).toMatchObject({ ok: true });

      const hold = holdNext();
      const answers = [post(servers[0], actor, ...held(changes))];
      try {
        await hold.reached;
        for (const [index, request] of then.entries()) {
          answers.push(post(servers[index + 1], actor, ...request(changes)));
          if (!together) await untilWaiting(index + 1);
        }
        await untilWaiting(then.length);
      } finally {
        hold.release();
      }
      const settled = await Promise.all(answers);

      const [note] = await query(`SELECT text, md_child_order AS "order" FROM node WHERE id = '${id}'`);
      const stored = (await query(`SELECT record::json->>'text' AS text FROM "__datafn_changes" WHERE record_id = '${id}' ORDER BY server_seq`)).map((change) => change.text);
      if (!text) expect(eitherOrder).toContainEqual(stored);
      expect({
        text: note.text,
        order: note.order,
        changes: await rowCount('__datafn_changes', `record_id = '${id}'`),
        blocks: await rowCount('node', `id = '${id}-block'`),
        answered: settled.map(({ ok }) => ok)
      }).toEqual({ text: text ?? stored.at(-1), order: [order], changes: expectedChanges, blocks, answered: settled.map(() => true) });
    });
  });
});

it('stores the receipt in the transaction of the write', async () => {
  const actor = 'test-receipt';
  const { created } = noteChanges('node:test-receipt');
  const receipt = [{ field: 'namespace', op: 'eq' as const, value: resolveAccountUserNamespace(actor) }];
  const hold = holdNext();
  const answer = post(servers[0], actor, 'mutation', created);
  try {
    const trx = await hold.reached;
    expect(await trx.internal.findMany('__datafn_idempotency', receipt)).toHaveLength(1);
    expect(await observer.adapter.internal.findMany('__datafn_idempotency', receipt)).toEqual([]);
  } finally {
    hold.release();
  }
  expect(await answer).toMatchObject({ ok: true });
  expect(await observer.adapter.internal.findMany('__datafn_idempotency', receipt)).toHaveLength(1);
});

describe.each([
  { mode: 'request', events: 0, pending: 1 },
  { mode: 'commit', events: 1, pending: 0 }
])('in $mode mode', ({ mode, events, pending }) => {
  it.each<{ route: Route; body: (mutation: object) => unknown }>([
    { route: 'mutation', body: (mutation) => mutation },
    { route: 'push', body: (mutation) => ({ clientId: 'file-deletion-events-test', mutations: [mutation] }) },
    { route: 'transact', body: (mutation) => ({ atomic: true, steps: [{ mutation }] }) }
  ])('a $route schedules a file deletion only the $mode way', async ({ route, body }) => {
    const actor = `test-deletion-${mode}-${route}`;
    const id = `file:${actor}`;
    const server = mode === 'request' ? servers[1] : await startFileDeletionServer(databases[1].adapter);
    try {
      expect(await post(server, actor, 'mutation', insertTestFile(id, `file_${mode}_${route}`))).toMatchObject({ ok: true });
      expect(await post(server, actor, route, body(fileTestMutation('delete', id)))).toMatchObject({ ok: true });
      expect(await rowCount('file', `id = '${id}'`)).toBe(0);
      expect(await rowCount('__datafn_commit_events', `record_id = '${id}'`)).toBe(events);
      expect(await rowCount('account_file_deletions', `record_id = '${id}'`)).toBe(pending);
    } finally {
      if (mode === 'commit') await server.close();
    }
  });
});
