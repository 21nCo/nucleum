import { createHash, randomBytes } from 'node:crypto';
import {
  OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  OAUTH_AUTHORIZE_PATH,
  OAUTH_REVOCATION_PATH,
  OAUTH_TOKEN_PATH,
  type OAuthAuthorizationRequestParams
} from '@authfn/oauth-provider';
import { createAuthFnBearerIdentityResolver } from '@authfn/multi-region';
import { interfaceContract, type InterfaceApp } from '@nucleum/schema/interfaces';
import { Resource } from '@nucleum/schema/resource.enum';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticateAppToken } from '../api/router.js';
import { createAccountCredentialPlacementIndex } from '../lookup/placements.js';
import { createAccountTestHarness, type AccountTestHarness } from '../testing/harness.js';
import {
  ACCOUNT_TEST_ORIGIN, expectPostOk, issueAppKey, kvMergeMutation, mcpClientFor, postJson, signUpAccount
} from '../testing/interface-requests.js';
import { accountOAuthProviderRuntime, rhombusOAuthClient } from './provider.js';

const client = { clientId: 'test-client', name: 'Test client', redirectUris: ['https://client.example.test/callback'] };
const nodes = '/v1/nucleum/nodes';
const note = { label: 'OAuth interface test', contentType: 'SIMPLE_TEXT' };

let harness: AccountTestHarness;
let owner: Awaited<ReturnType<typeof signUpAccount>>;

const handle = (request: Request) => harness.app.fetch(request);
const withClient = mcpClientFor(handle);
const post = (path: string, headers: HeadersInit, body: unknown) => postJson(handle, path, headers, body);
const send = (path: string, init?: RequestInit) => handle(new Request(new URL(path, ACCOUNT_TEST_ORIGIN), init));
const bearerHeaders = (token: string) => ({ authorization: `Bearer ${token}` });

/** Starts a fresh authorization-code flow for the app's canonical audience. */
function authorization(app: InterfaceApp, scope: string[], oauthClient = client) {
  const verifier = randomBytes(32).toString('base64url');
  const params: OAuthAuthorizationRequestParams = {
    response_type: 'code',
    client_id: oauthClient.clientId,
    redirect_uri: oauthClient.redirectUris[0],
    scope: scope.join(' '),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: `https://mcp.${app}.app/mcp/${app}`
  };
  return { params, verifier, path: `/auth${OAUTH_AUTHORIZE_PATH}?${new URLSearchParams({ ...params })}` };
}

/** Uses the same consent and token endpoints as OAuth clients. */
async function issueToken(flow: ReturnType<typeof authorization>) {
  const approved = await post(`/auth${OAUTH_AUTHORIZE_PATH}`, owner, { ...flow.params, decision: 'approve' });
  await expectPostOk(approved);
  const { data } = await approved.json() as { data: { redirectTo: string } };
  const code = new URL(data.redirectTo).searchParams.get('code');
  expect(code).toBeTruthy();
  const exchanged = await send(`/auth${OAUTH_TOKEN_PATH}`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: code!,
      client_id: flow.params.client_id,
      redirect_uri: flow.params.redirect_uri,
      code_verifier: flow.verifier
    })
  });
  await expectPostOk(exchanged);
  const { access_token, refresh_token } = await exchanged.json() as { access_token: string; refresh_token: string };
  return { token: access_token, refreshToken: refresh_token, headers: bearerHeaders(access_token) };
}

/** Calls the MCP route directly to inspect its HTTP auth response. */
function listTools(app: InterfaceApp, headers: Record<string, string>) {
  return post(interfaceContract[app].mcpPath, { ...headers, accept: 'application/json, text/event-stream' },
    { jsonrpc: '2.0', id: 1, method: 'tools/list' });
}

async function expectBearerRefusal(response: Response, app: InterfaceApp) {
  expect(response.status).toBe(401);
  expect(response.headers.get('www-authenticate')).toContain(`Bearer realm="${app}"`);
}

/** Changes the credential at the last test-controlled boundary of an in-flight request. */
async function changeTokenState(state: 'valid' | 'revoked' | 'expired', token: string, expiresAt: number) {
  if (state === 'revoked') {
    await expectPostOk(await send(`/auth${OAUTH_REVOCATION_PATH}`, {
      method: 'POST',
      body: new URLSearchParams({ client_id: client.clientId, token })
    }));
  } else if (state === 'expired') {
    vi.setSystemTime(expiresAt + 1);
  }
}

beforeEach(async () => {
  const runtime = accountOAuthProviderRuntime();
  harness = createAccountTestHarness({ oauthProvider: {
    ...runtime,
    clients: [...runtime.clients, client]
  } });
  owner = await signUpAccount(handle, 'test-oauth-owner@example.test');
});

afterEach(async () => {
  vi.useRealTimers();
  await harness.reset();
});

describe('OAuth account interfaces', () => {
  it('uses one audience for REST and MCP, including REST-backed tools and the scoped focus read', async () => {
    const { headers } = await issueToken(authorization('nucleum', ['nucleum:read', 'nucleum:write']));
    const snapshot = {
      currentSessionId: 'test-running-session', start: new Date().toISOString(), isSessionRunning: true, type: 'COUNTUP'
    };
    await expectPostOk(await post('/datafn/mutation', owner,
      kvMergeMutation(Resource.pointSessionSnapshotv2, snapshot, 'test-client', 'test-focus-snapshot')));

    const written = await post(nodes, { ...headers, 'idempotency-key': 'test-rest-note' }, note);
    const row = await written.json() as { id: string };
    expect(written.status, JSON.stringify(row)).toBe(201);
    const read = await send(`${nodes}/${encodeURIComponent(row.id)}`, { headers });
    await expectPostOk(read);
    expect(await read.json()).toMatchObject({ id: row.id, label: note.label });

    await withClient('nucleum', headers, async (mcp) => {
      const search = await mcp.callTool('search', { q: note.label, resource: 'node' });
      expect(search.structuredContent).toMatchObject({ data: expect.arrayContaining([expect.objectContaining({ id: row.id })]) });
      const captured = await mcp.callTool('capture_note', { text: 'OAuth capture', idempotencyKey: 'test-mcp-note' });
      expect(captured.structuredContent).toMatchObject({ note: { label: 'OAuth capture' } });
      const focus = await mcp.callTool('current_focus_session', {});
      expect(focus.structuredContent).toEqual({ session: {
        id: snapshot.currentSessionId, startedAt: snapshot.start, type: 'COUNTUP',
        plannedDurationSeconds: null, focusItemIds: null
      } });
    });

    await expectBearerRefusal(await listTools('memotron', headers), 'memotron');
    await expectBearerRefusal(await send('/v1/memotron/nodes', { headers }), 'memotron');
    const sync = await post('/datafn/query', headers, { resource: 'node', version: 1 });
    expect(sync.status).toBe(401);
    const syncWrite = await post('/datafn/mutation', headers,
      kvMergeMutation(Resource.pointSessionSnapshotv2, snapshot, 'test-client', 'test-public-sync-write'));
    expect(syncWrite.status).toBe(401);
  });

  it('gives read-only OAuth and personal access tokens the same write refusal, and keeps PAT revocation', async () => {
    const { headers } = await issueToken(authorization('nucleum', ['nucleum:read']));
    const pat = await issueAppKey(handle, owner, ['nucleum:read']);
    const patHeaders = bearerHeaders(pat.secret);
    const oauthRead = await send(nodes, { headers });
    const patRead = await send(nodes, { headers: patHeaders });
    await expectPostOk(oauthRead);
    await expectPostOk(patRead);
    expect(await oauthRead.json()).toEqual(await patRead.json());
    await expectPostOk(await listTools('nucleum', patHeaders));

    const [oauthWrite, patWrite] = await Promise.all([post(nodes, headers, note), post(nodes, patHeaders, note)]);
    expect(oauthWrite.status).toBe(403);
    expect(patWrite.status).toBe(403);
    expect(oauthWrite.headers.get('www-authenticate')).toEqual(patWrite.headers.get('www-authenticate'));
    expect(await oauthWrite.json()).toEqual(await patWrite.json());

    const revoked = await send(`/auth/api-keys/${encodeURIComponent(pat.keyId)}`, { method: 'DELETE', headers: owner });
    expect(revoked.ok).toBe(true);
    await expectBearerRefusal(await listTools('nucleum', patHeaders), 'nucleum');
    await expectBearerRefusal(await send(nodes, { headers: patHeaders }), 'nucleum');
  });

  it('routes issued access tokens using the same credential index as PATs, then refuses revocation', async () => {
    const { headers, token, refreshToken } = await issueToken(authorization('nucleum', ['nucleum:read']));
    const pat = await issueAppKey(handle, owner, ['nucleum:read']);
    const resolve = createAuthFnBearerIdentityResolver({ index: createAccountCredentialPlacementIndex(harness.regionLookupStore) });
    const identity = (authorization: Record<string, string>) => resolve(new Request(ACCOUNT_TEST_ORIGIN, { headers: authorization }));
    const patIdentity = await identity(bearerHeaders(pat.secret));
    expect(patIdentity).not.toBeNull();
    expect(await identity(bearerHeaders(token))).toEqual(patIdentity);

    await expectPostOk(await send(`/auth${OAUTH_REVOCATION_PATH}`, {
      method: 'POST',
      body: new URLSearchParams({ client_id: client.clientId, token: refreshToken })
    }));
    expect(await identity(headers)).toBeNull();
    await expectBearerRefusal(await send(nodes, { headers }), 'nucleum');
  });

  it('refuses expired OAuth and interactive bearer tokens', async () => {
    const interactive = owner.cookie.split('; ').find((pair) => pair.startsWith('nucleus.session='))!;
    const interactiveHeaders = bearerHeaders(decodeURIComponent(interactive.split('=', 2)[1]));
    await expectPostOk(await send('/datafn/status', { headers: interactiveHeaders }));
    await expectBearerRefusal(await send(nodes, { headers: interactiveHeaders }), 'nucleum');
    const { headers } = await issueToken(authorization('nucleum', ['nucleum:read']));
    await expectPostOk(await send(nodes, { headers }));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + (OAUTH_ACCESS_TOKEN_TTL_SECONDS + 1) * 1000 });
    await expectBearerRefusal(await send(nodes, { headers }), 'nucleum');
  });

  it('requires the OAuth access token to remain current when verification finishes', async () => {
    const started = new Date('2026-01-01T00:00:00Z');
    const expiresAt = new Date(started.getTime() + 1000);
    vi.useFakeTimers({ toFake: ['Date'], now: started });
    const request = new Request(new URL(nodes, ACCOUNT_TEST_ORIGIN), {
      headers: bearerHeaders('test-oauth-token')
    });
    await expect(authenticateAppToken('nucleum', 'read', request, {
      authenticate: () => null,
      verifyOAuthAccess: async (_token, resource) => {
        vi.setSystemTime(expiresAt.getTime() + 1);
        return {
          tokenId: 'test-access',
          grantId: 'test-grant',
          clientId: client.clientId,
          userId: 'test-user',
          resource,
          scopes: ['nucleum:read'],
          issuedAt: started,
          expiresAt
        };
      }
    })).rejects.toMatchObject({ status: 401 });
  });

  it.each(['valid', 'revoked', 'expired', 'unverifiable'] as const)('reauthorizes a REST save after the OAuth token becomes %s', async (state) => {
    const pat = await issueAppKey(handle, owner, ['nucleum:read']);
    vi.useFakeTimers({ toFake: ['Date'] });
    const expiresAt = Date.now() + OAUTH_ACCESS_TOKEN_TTL_SECONDS * 1000;
    const { headers, token } = await issueToken(authorization('nucleum', ['nucleum:read', 'nucleum:write']));
    const { executor } = await harness.services.getSyncServer();
    const transact = executor.transact.bind(executor);
    const lookup = vi.spyOn(harness.database, 'findOne');
    const write = vi.spyOn(executor, 'transact').mockImplementationOnce(async (payload, context) => {
      if (state === 'unverifiable') {
        lookup.mockRejectedValueOnce(new Error('test OAuth store unavailable'));
      } else {
        await changeTokenState(state, token, expiresAt);
      }
      lookup.mockClear();
      return transact(payload, context);
    });

    const result = await post(nodes, headers, note);
    expect(write).toHaveBeenCalledOnce();
    const saved = await send(nodes, { headers: bearerHeaders(pat.secret) });
    await expectPostOk(saved);
    if (state === 'valid') {
      expect(result.status).toBe(201);
      expect(await saved.json()).toMatchObject({ data: [{ label: note.label }] });
      expect(lookup.mock.calls.some(([query]) => query.model.endsWith('oauth_provider_tokens'))).toBe(true);
    } else if (state === 'unverifiable') {
      expect.soft(result.status).toBe(500);
      expect.soft(await result.json()).toMatchObject({ code: 'internal', detail: 'The request could not be completed.' });
      expect(await saved.json()).toMatchObject({ data: [] });
    } else {
      const refused = await post(nodes, headers, note);
      await expectBearerRefusal(refused, 'nucleum');
      expect.soft(result.status).toBe(401);
      expect.soft(result.headers.get('www-authenticate')).toBe(refused.headers.get('www-authenticate'));
      expect.soft(await result.json()).toEqual(await refused.json());
      expect(await saved.json()).toMatchObject({ data: [] });
    }
  });

  it.each(['valid', 'revoked', 'expired'] as const)('reauthorizes a focus read after the OAuth token becomes %s at the limiter', async (state) => {
    const snapshot = {
      currentSessionId: 'test-focus-read', start: new Date().toISOString(), isSessionRunning: true, type: 'COUNTUP'
    };
    await expectPostOk(await post('/datafn/mutation', owner,
      kvMergeMutation(Resource.pointSessionSnapshotv2, snapshot, 'test-client', 'test-focus-read')));
    vi.useFakeTimers({ toFake: ['Date'] });
    const expiresAt = Date.now() + OAUTH_ACCESS_TOKEN_TTL_SECONDS * 1000;
    const { headers, token } = await issueToken(authorization('nucleum', ['nucleum:read']));
    const query = vi.spyOn(harness.datafnDatabase, 'findMany');
    const lookup = vi.spyOn(harness.database, 'findOne');
    const store = harness.services.infra.stores.atomicKv!;
    const increment = store.incr.bind(store);
    const atQueryLimit = vi.fn(async () => {
      await changeTokenState(state, token, expiresAt);
      lookup.mockClear();
    });
    vi.spyOn(store, 'incr').mockImplementation(async (input) => {
      const result = await increment(input);
      if (input.key.startsWith('ratelimit:query:')) await atQueryLimit();
      return result;
    });
    const response = await post(interfaceContract.nucleum.mcpPath, { ...headers, accept: 'application/json, text/event-stream' },
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'current_focus_session', arguments: {} } });

    await expectPostOk(response);
    expect(atQueryLimit).toHaveBeenCalledOnce();
    const message = await response.json();
    if (state === 'valid') {
      expect(message).toMatchObject({ result: { structuredContent: { session: { id: snapshot.currentSessionId } } } });
      expect(lookup.mock.calls.some(([query]) => query.model.endsWith('oauth_provider_tokens'))).toBe(true);
    } else {
      expect.soft(query.mock.calls.length).toBe(0);
      expect(message).toMatchObject({ result: { isError: true, structuredContent: {
        error: { code: 'unauthenticated', details: { status: 401 } }
      } } });
    }
  });

  it('requires separate consent for each app before Rhombus can receive a code', async () => {
    const memotron = authorization('memotron', ['memotron:read'], rhombusOAuthClient);
    const pointron = authorization('pointron', ['pointron:read'], rhombusOAuthClient);
    const requestCode = (flow: ReturnType<typeof authorization>) => send(flow.path, { headers: owner });
    const beforeConsent = await requestCode(memotron);
    expect(beforeConsent.status).toBe(403);
    expect(beforeConsent.headers.get('location')).toBeNull();
    const { headers } = await issueToken(memotron);
    await expectPostOk(await listTools('memotron', headers));
    const remembered = await requestCode(memotron);
    expect(remembered.status).toBe(302);
    expect(new URL(remembered.headers.get('location')!).searchParams.get('code')).toBeTruthy();
    const anotherApp = await requestCode(pointron);
    expect(anotherApp.status).toBe(403);
    expect(anotherApp.headers.get('location')).toBeNull();
  });
});
