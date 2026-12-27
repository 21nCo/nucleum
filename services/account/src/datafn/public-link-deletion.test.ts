import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveAccountAuthNamespace } from '../auth/constants.js';
import { cookiePairs, csrfFromCookies } from '../testing/cookies.js';
import { createAccountTestHarness, type AccountTestHarness } from '../testing/harness.js';

const base = 'http://127.0.0.1:8787';
let harness: AccountTestHarness;

afterEach(async () => {
  await harness.reset();
});

async function send(path: string, headers: Record<string, string>, body?: unknown, method = 'POST') {
  return harness.app.fetch(new Request(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: base, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  }));
}

/** Signs up an account and publishes a record-scope link to one of its records. */
async function shareRecord() {
  const signedUp = await send('/auth/sign-up/password', {}, {
    email: `links-${randomUUID()}@example.test`,
    password: [randomUUID().toUpperCase(), randomUUID(), '!'].join(''),
    sessionMode: 'hybrid'
  });
  expect(signedUp.status).toBe(200);
  const { data } = (await signedUp.json()) as { data: { session: { actorId: string } } };
  const cookies = cookiePairs(signedUp);
  const headers = {
    cookie: cookies.join('; '),
    'x-authfn-csrf': csrfFromCookies(cookies, 'nucleus')?.value ?? ''
  };
  const recordId = `objective:${randomUUID()}`;
  const label = `Shared ${randomUUID()}`;
  const inserted = await send('/datafn/mutation', headers, {
    resource: 'objective',
    version: 1,
    operation: 'insert',
    id: recordId,
    clientId: 'public-link-test',
    mutationId: `${recordId}-insert`,
    record: { label, type: 'INDEFINITE', status: 'NOT_STARTED' }
  });
  expect(inserted.status).toBe(200);
  const created = await send('/datafn/public-links', headers, { resource: 'objective', recordId });
  expect(created.status).toBe(200);
  const link = ((await created.json()) as { result: { id: string; token: string } }).result;
  return { userId: data.session.actorId, headers, recordId, label, link };
}

type Share = Awaited<ReturnType<typeof shareRecord>>;

async function readThroughLink(share: Share) {
  const response = await send('/datafn/query', { 'x-datafn-public-link-token': share.link.token }, {
    resource: 'objective',
    version: 1,
    filters: { id: share.recordId }
  });
  return { status: response.status, text: await response.text() };
}

async function resolveStatus(share: Share) {
  return (await send('/datafn/public-links/resolve', {}, { token: share.link.token })).status;
}

async function expectServed(share: Share) {
  expect(await resolveStatus(share)).toBe(200);
  const read = await readThroughLink(share);
  expect(read.status).toBe(200);
  expect(read.text).toContain(share.label);
}

async function expectRefused(share: Share) {
  expect(await resolveStatus(share)).toBe(404);
  const read = await readThroughLink(share);
  expect(read.status).toBe(403);
  expect(read.text).not.toContain(share.label);
}

describe('public links and account deletion', () => {
  it('follow the account that is deleted', async () => {
    harness = createAccountTestHarness({ enableRateLimit: false });
    const deleted = await shareRecord();
    const live = await shareRecord();
    await expectServed(deleted);

    expect((await send('/auth/account', deleted.headers, undefined, 'DELETE')).status).toBe(200);

    await expectRefused(deleted);
    await expectServed(live);
    const rows = await harness.datafnDatabase.findMany<{ id: string }>({
      model: 'publicLink',
      where: []
    });
    expect(rows.map((row) => row.id)).toEqual([live.link.id]);
    const directory = harness.services.infra.stores.directory!;
    expect(await directory.get(`datafn:publicLink:${deleted.link.id}`)).toBeNull();
    expect(await directory.get(`datafn:publicLink:${live.link.id}`)).not.toBeNull();
  });

  it('depend on the owner account record', async () => {
    harness = createAccountTestHarness({ enableRateLimit: false });
    const share = await shareRecord();
    await expectServed(share);

    await harness.database.delete({
      model: 'users',
      where: [{ field: 'id', operator: 'eq', value: share.userId }],
      namespace: resolveAccountAuthNamespace()
    });

    await expectRefused(share);
  });
});
