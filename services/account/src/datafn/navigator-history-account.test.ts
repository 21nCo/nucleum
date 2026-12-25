import { kvId } from '@datafn/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { createAccountTestHarness, type AccountTestHarness } from '../testing/harness.js';
import {
  ACCOUNT_TEST_ORIGIN,
  createAppKey,
  kvMergeMutation,
  postJson,
  signUpAccount
} from '../testing/interface-requests.js';

const HEADER = 'x-nucleum-account';
const LIST = 'navigatorHistory';
const CLIENT = 'page-list-test';
const appOrigin = 'https://app.example.test';

let harness: AccountTestHarness;
let session: Record<string, string>;
let apiKey: Record<string, string>;
let account: string;
let otherAccount: string;
let sequence = 0;

const handle = (request: Request) => harness.app.fetch(request);

async function signUp(email: string) {
  const headers = await signUpAccount(handle, email);
  const response = await handle(new Request(`${ACCOUNT_TEST_ORIGIN}/auth/session`, { headers }));
  const { data } = await response.json() as { data: { session: { actorId: string } } };
  return { headers, account: `user:${data.session.actorId}` };
}

const NOTE_ID = 'node:page-list-test';

/** Each credential with a record it may change: the page list, or a note for an API key. */
const credentials = {
  session: {
    headers: () => session,
    save: (value: string) => kvMergeMutation(LIST, { value }, CLIENT, nextMutationId()),
    stored: async () => (await read('kv', kvId(LIST), 'value') as { value?: string } | undefined)?.value
  },
  'API key': {
    headers: () => apiKey,
    save: (value: string) => ({
      resource: 'node', version: 1, id: NOTE_ID, operation: 'merge',
      record: { label: value }, clientId: CLIENT, mutationId: nextMutationId()
    }),
    stored: () => read('node', NOTE_ID, 'label')
  }
};

const nextMutationId = () => `page-list-${++sequence}`;

async function read(resource: string, id: string, field: string): Promise<unknown> {
  const response = await postJson(handle, '/datafn/query', session, {
    resource, version: 1, filters: { id: { eq: id } }, select: ['id', field]
  });
  expect(response.status).toBe(200);
  const { result } = await response.json() as { result: { data: Record<string, unknown>[] } };
  return result.data[0]?.[field];
}

const routes: Record<string, (save: object) => unknown> = {
  mutation: (save) => save,
  push: (save) => ({ clientId: CLIENT, mutations: [save] }),
  transact: (save) => ({ atomic: true, steps: [{ mutation: save }] })
};

const cases = (Object.keys(credentials) as (keyof typeof credentials)[]).flatMap((name) =>
  Object.keys(routes).map((route) => ({ name, route })));

/** Saves `value` through `route`, with `carried` as the account header when given. */
function send({ name, route }: (typeof cases)[number], value: string, carried?: string) {
  const { headers, save } = credentials[name];
  return postJson(
    handle, `/datafn/${route}`,
    { ...headers(), ...(carried !== undefined && { [HEADER]: carried }) },
    routes[route](save(value))
  );
}

beforeAll(async () => {
  harness = createAccountTestHarness({ enableRateLimit: false, corsOrigins: [ACCOUNT_TEST_ORIGIN, appOrigin] });
  const first = await signUp('page-list@example.test');
  session = first.headers;
  account = first.account;
  otherAccount = (await signUp('page-list-other@example.test')).account;
  apiKey = await createAppKey(handle, session, ['nucleum:*']);
  const note = await postJson(handle, '/datafn/mutation', session, {
    resource: 'node', version: 1, id: NOTE_ID, operation: 'insert',
    record: { label: 'Note', contentType: 'text' }, clientId: CLIENT, mutationId: nextMutationId()
  });
  expect(note.status).toBe(200);
});

describe('a changing request and the account it carries', () => {
  it.each(cases)('is stored without the header: $name, $route', async (entry) => {
    expect((await send(entry, `plain ${entry.route}`)).status).toBe(200);
    expect(await credentials[entry.name].stored()).toBe(`plain ${entry.route}`);
  });

  it.each(cases)('is stored with the signed-in account: $name, $route', async (entry) => {
    expect((await send(entry, `carried ${entry.route}`, account)).status).toBe(200);
    expect(await credentials[entry.name].stored()).toBe(`carried ${entry.route}`);
  });

  it.each(cases)('is refused with any other value: $name, $route', async (entry) => {
    expect((await send(entry, 'before')).status).toBe(200);
    const values = [
      otherAccount, '', 'user:', 'not an account', account.slice('user:'.length), `${account}, ${account}`
    ];
    for (const value of values) {
      const response = await send(entry, 'after', value);
      expect(response.status, value).toBe(403);
      expect(await response.json()).toEqual({
        ok: false,
        error: { code: 'ACCOUNT_MISMATCH', message: expect.any(String), details: { path: '$' } }
      });
    }
    expect(await credentials[entry.name].stored()).toBe('before');
  });

  it('is refused when the header is sent twice', async () => {
    const headers = new Headers(session);
    headers.append(HEADER, account);
    headers.append(HEADER, account);
    expect((await postJson(handle, '/datafn/mutation', headers, credentials.session.save('twice'))).status).toBe(403);
    expect(await credentials.session.stored()).not.toBe('twice');
  });

  it('keeps the usual answers to a missing or refused credential', async () => {
    const save = credentials.session.save('nobody');
    const withoutSession: HeadersInit[] = [{}, { [HEADER]: account }];
    for (const headers of withoutSession) {
      const anonymous = await postJson(handle, '/datafn/mutation', headers, save);
      expect(anonymous.status).toBe(403);
      expect(await anonymous.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    }
    const refused = await postJson(
      handle, '/datafn/mutation', { authorization: 'Bearer not-a-real-token', [HEADER]: account }, save
    );
    expect(refused.status).toBe(401);
  });

  it('leaves reads alone', async () => {
    const response = await postJson(handle, '/datafn/query', { ...session, [HEADER]: otherAccount }, {
      resource: 'node', version: 1
    });
    expect(response.status).toBe(200);
  });

  it('lets a browser send the header after preflight', async () => {
    const preflight = await handle(new Request(`${ACCOUNT_TEST_ORIGIN}/datafn/mutation`, {
      method: 'OPTIONS',
      headers: {
        origin: appOrigin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': `content-type,${HEADER}`
      }
    }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(appOrigin);
    expect(preflight.headers.get('access-control-allow-headers')?.split(',')).toContain(HEADER);
  });
});
