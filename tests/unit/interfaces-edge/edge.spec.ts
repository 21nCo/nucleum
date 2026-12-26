import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashAuthFnCredential } from "authfn/core/credential-placement";
import { registerAccountCors } from "../../../services/account/src/http/cors";
import { registerInterfaceRouting } from "../../../services/account/src/interfaces/routing";
import {
  createAccountCredentialPlacementIndex,
  createAccountPlacementDirectory
} from "../../../services/account/src/lookup/placements";
import { createMapAtomicKv } from "../../../services/account/src/testing/atomic-kv";
import { createAccountTestHarness } from "../../../services/account/src/testing/harness";
import { issueAppKey, signUpAccount } from "../../../services/account/src/testing/interface-requests";
import { createInMemoryRegionLookupStore } from "../../../services/account/src/testing/memory-lookup";
import {
  createInterfacesEdge,
  MAX_BODY_BYTES,
  REGION_TIMEOUT_MS
} from "../../../services/interfaces-edge/src/edge";
import type { EdgeConfig } from "../../../services/interfaces-edge/src/config";

const ORIGIN = "https://web.memotron.example";
const REGIONS = ["alpha", "beta"] as const;
const KEYRING = JSON.stringify({ active: { keyId: "test", secret: "fake-routing-secret-".repeat(3) } });
const TOKEN = "fake-token-placed-in-beta";
const USER = "fake-user";
const APPS = ["memotron", "pointron", "nucleum"] as const;

const config: EdgeConfig = {
  authNamespace: "test",
  corsOrigins: [ORIGIN],
  regions: REGIONS.map((id) => ({ id, binding: `ACCOUNT_${id.toUpperCase()}` })),
  apps: APPS.map((app) => ({
    app,
    mcpHost: `mcp.${app}.example`,
    apiHost: `api.${app}.example`,
    authorities: Object.fromEntries(REGIONS.map((id) => [id, `https://account-${id}.${app}.example`]))
  }))
};

type RegionId = (typeof REGIONS)[number];
type Answer = (request: Request) => Response | Promise<Response>;

const lookupStore = createInMemoryRegionLookupStore();
const directory = createAccountPlacementDirectory(lookupStore);
const credentialIndex = createAccountCredentialPlacementIndex(lookupStore);
const log = vi.fn();
let calls: { region: string; request: Request }[];
let served: string[];
let answers: Record<RegionId, Answer>;
let regions: Record<string, Hono>;
let transport: (region: string, request: Request) => Promise<Response>;

/** A region whose routes sit behind the account service's real routing check. */
function createRegion(id: RegionId, keyring = KEYRING): Hono {
  const app = new Hono();
  registerAccountCors(app, [ORIGIN]);
  registerInterfaceRouting({
    app,
    routing: { readKeyring: async () => keyring },
    regionId: id,
    lookupStore,
    atomicKv: createMapAtomicKv()
  });
  app.all("*", (c) => {
    served.push(id);
    return answers[id](c.req.raw);
  });
  return app;
}

function createEdge(overrides: Partial<Parameters<typeof createInterfacesEdge>[0]> = {}) {
  return createInterfacesEdge({
    config,
    placementDirectory: directory,
    credentialIndex,
    readKeyring: async () => KEYRING,
    fetch: (region, request) => transport(region, request),
    log,
    ...overrides
  });
}

let edge: ReturnType<typeof createEdge>;

function send(url: string, init: RequestInit = {}, token: string | null = TOKEN): Promise<Response> {
  const headers = new Headers({ origin: ORIGIN, ...(init.headers as Record<string, string>) });
  if (token) headers.set("authorization", `Bearer ${token}`);
  return edge(new Request(url, { ...init, headers }));
}

async function expectProblem(response: Response, status: number, code: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ status, code });
  expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  expect(response.headers.get("access-control-expose-headers")).toContain("www-authenticate");
}

beforeEach(async () => {
  lookupStore.clear();
  log.mockClear();
  calls = [];
  served = [];
  answers = {
    alpha: () => Response.json({ region: "alpha" }),
    beta: () => Response.json({ region: "beta" })
  };
  regions = { alpha: createRegion("alpha"), beta: createRegion("beta") };
  transport = async (region, request) => {
    calls.push({ region, request: request.clone() });
    return regions[region]!.fetch(request);
  };
  await directory.putIfAbsent({
    identityKey: USER,
    regionId: "beta",
    epoch: 1,
    state: "active",
    updatedAt: new Date().toISOString()
  });
  await credentialIndex.put({
    credentialHash: hashAuthFnCredential(TOKEN),
    identityKey: USER,
    expiresAt: new Date(Date.now() + 60_000)
  });
  edge = createEdge();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("routing by token placement", () => {
  it.each([
    ["https://mcp.memotron.example/mcp/memotron", "https://account-beta.memotron.example/mcp/memotron"],
    ["https://api.pointron.example/v1/pointron", "https://account-beta.pointron.example/v1/pointron"],
    [
      "https://api.nucleum.example/v1/nucleum/notes/a%2Fb?limit=5&x=%20",
      "https://account-beta.nucleum.example/v1/nucleum/notes/a%2Fb?limit=5&x=%20"
    ]
  ])("sends %s to the home region alone", async (url, regional) => {
    let received = "";
    answers.beta = async (request) => {
      received = await request.text();
      return Response.json({ region: "beta" }, { status: 201 });
    };
    const response = await send(url, {
      method: "POST",
      headers: { cookie: "nucleus.session=fake", "idempotency-key": "k1", "x-authfn-routing-assertion": "forged" },
      body: '{"title":"Fake note"}'
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ region: "beta" });
    expect(calls.map(({ region }) => region)).toEqual(["beta"]);
    const { request } = calls[0]!;
    expect(request.url).toBe(regional);
    expect(request.method).toBe("POST");
    expect(received).toBe('{"title":"Fake note"}');
    expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(request.headers.get("idempotency-key")).toBe("k1");
    expect(request.headers.get("x-authfn-routing-assertion")).not.toBe("forged");
    expect(request.headers.get("cookie")).toBeNull();
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  });

  it.each([
    ["no token", null],
    ["an unknown token", "fake-unknown-token"],
    ["a token shaped like a JWT", `e30.${btoa('{"iss":"https://account-beta.memotron.example"}')}.sig`]
  ])("challenges %s without calling a region", async (_name, token) => {
    const response = await send("https://mcp.memotron.example/mcp/memotron", { method: "POST", body: "{}" }, token);
    expect(response.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://mcp.memotron.example/.well-known/oauth-protected-resource/mcp/memotron"'
    );
    expect(response.headers.get("www-authenticate")).toMatch(/^Bearer .*error="invalid_token"/);
    await expectProblem(response, 401, "unauthenticated");
    expect(calls).toEqual([]);
  });

  it.each([401, 403] as const)("points a region's %i challenge at the stable metadata", async (status) => {
    answers.beta = () => Response.json({ code: "from-region" }, {
      status,
      headers: {
        "www-authenticate": status === 401
          ? 'Bearer realm="memotron"'
          : 'Bearer realm="memotron", error="insufficient_scope", scope="memotron:read memotron:write", resource_metadata="https://account-beta.memotron.example/x"'
      }
    });
    const response = await send("https://api.memotron.example/v1/memotron/notes?limit=1");
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ code: "from-region" });
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain(
      'resource_metadata="https://api.memotron.example/.well-known/oauth-protected-resource/v1/memotron/notes?limit=1"'
    );
    expect(challenge).not.toContain("account-beta");
    for (const parameter of status === 401
      ? ['error="invalid_token"']
      : [
          'error="insufficient_scope"',
          'error_description="The access token lacks a required scope."',
          'scope="memotron:read memotron:write"'
        ]) {
      expect(challenge).toContain(parameter);
    }
    expect(calls).toHaveLength(1);
  });

  it("keeps the reason of a region's challenge with unquoted values", async () => {
    answers.beta = () => new Response(null, {
      status: 403,
      headers: { "www-authenticate": "Bearer error=insufficient_scope, scope=memotron:write" }
    });
    const response = await send("https://api.memotron.example/v1/memotron/notes");
    const challenge = response.headers.get("www-authenticate");
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain('error_description="The access token lacks a required scope."');
    expect(challenge).toContain('scope="memotron:write"');
  });

  it.each([
    ["https://api.memotron.example", "/v1/memotron/notes/fake-note"],
    ["https://mcp.memotron.example", "/mcp/memotron"]
  ])("adds the stable metadata to a 403 without a challenge from %s", async (origin, path) => {
    const body = { status: 403, code: "forbidden", detail: "This token may not reach that record." };
    answers.beta = () => Response.json(body, {
      status: 403,
      headers: { "content-type": "application/problem+json" }
    });
    const response = await send(`${origin}${path}`);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource${path}"`);
    expect(challenge).toContain('error="access_denied"');
    expect(challenge).not.toContain("scope");
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    await expectProblem(response.clone(), 403, "forbidden");
    expect(await response.json()).toEqual(body);
    expect(calls).toHaveLength(1);
  });

  it("follows a placement that moved, retrying once", async () => {
    expect((await send("https://api.memotron.example/v1/memotron/notes")).status).toBe(200);
    await directory.compareAndSet({
      identityKey: USER,
      expectedEpoch: 1,
      expectedState: "active",
      placement: {
        identityKey: USER,
        regionId: "alpha",
        epoch: 2,
        state: "active",
        updatedAt: new Date().toISOString()
      }
    });
    calls = [];
    served = [];
    const response = await send("https://api.memotron.example/v1/memotron/notes", { method: "POST", body: "{}" });
    expect(await response.json()).toEqual({ region: "alpha" });
    expect(calls.map(({ region }) => region)).toEqual(["beta", "alpha"]);
    expect(served).toEqual(["alpha"]);
  });
});

describe("requests the edge answers itself", () => {
  it("answers 503 when the home region is down and calls no other", async () => {
    const called: string[] = [];
    transport = async (region) => {
      called.push(region);
      throw new TypeError("fake network failure");
    };
    const response = await send("https://api.memotron.example/v1/memotron/notes");
    expect(response.headers.get("retry-after")).toBe("5");
    await expectProblem(response, 503, "region_unavailable");
    expect(called).toEqual(["beta"]);
    expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN);
  });

  it("answers 504 when the home region does not answer in time", async () => {
    const called: string[] = [];
    let reached = (): void => undefined;
    const sent = new Promise<void>((resolve) => { reached = resolve; });
    transport = (region) => {
      called.push(region);
      reached();
      return new Promise(() => undefined);
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pending = send("https://api.memotron.example/v1/memotron/notes");
    await sent;
    await vi.advanceTimersByTimeAsync(REGION_TIMEOUT_MS);
    await expectProblem(await pending, 504, "region_timeout");
    expect(called).toEqual(["beta"]);
  });

  it("answers 502, not a challenge, when the region refuses its assertion", async () => {
    regions.beta = createRegion("beta", KEYRING.replaceAll("fake-routing", "other-routing"));
    const response = await send("https://mcp.memotron.example/mcp/memotron", { method: "POST", body: "{}" });
    expect(response.headers.get("www-authenticate")).toBeNull();
    await expectProblem(response, 502, "region_refused");
    expect(served).toEqual([]);
  });

  it("answers 503 when the lookup store or the keyring is unavailable", async () => {
    edge = createEdge({
      credentialIndex: { ...credentialIndex, resolve: () => Promise.reject(new Error("fake outage")) }
    });
    await expectProblem(await send("https://api.memotron.example/v1/memotron/notes"), 503, "unavailable");
    edge = createEdge({ readKeyring: async () => undefined });
    await expectProblem(await send("https://api.memotron.example/v1/memotron/notes"), 503, "unavailable");
    expect(calls).toEqual([]);
  });

  it.each([
    ["https://api.memotron.example/v1/memotron/notes", MAX_BODY_BYTES.api],
    ["https://mcp.memotron.example/mcp/memotron", MAX_BODY_BYTES.mcp]
  ])("bounds the body of %s", async (url, limit) => {
    expect((await send(url, { method: "POST", body: "x".repeat(limit) })).status).toBe(200);
    await expectProblem(await send(url, { method: "POST", body: "x".repeat(limit + 1) }), 413, "body_too_large");
    expect(calls).toHaveLength(1);
  });

  it("answers preflights from the allowed origins only", async () => {
    const preflight = (origin: string) => edge(new Request("https://mcp.memotron.example/mcp/memotron", {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "POST" }
    }));
    const allowed = await preflight(ORIGIN);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(allowed.headers.get("access-control-allow-headers")).toContain("authorization");
    expect((await preflight("https://other.example")).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it.each([
    "https://mcp.memotron.example/mcp/pointron",
    "https://mcp.memotron.example/v1/memotron",
    "https://api.memotron.example/v1/memotronic",
    "https://api.memotron.example/auth/session",
    "https://api.memotron.example/.well-known/oauth-protected-resource/v1/pointron",
    "https://unknown.example/mcp/memotron",
    "http://mcp.memotron.example/mcp/memotron"
  ])("answers 404 for %s", async (url) => {
    await expectProblem(await send(url), 404, "not_found");
    expect(calls).toEqual([]);
  });
});

describe("protected resource metadata", () => {
  const cases = APPS.flatMap((app) => [
    [`https://mcp.${app}.example`, "", `/mcp/${app}`, app],
    [`https://mcp.${app}.example`, `/mcp/${app}`, `/mcp/${app}`, app],
    [`https://api.${app}.example`, "?fresh=1", `/v1/${app}`, app],
    [`https://api.${app}.example`, `/v1/${app}/notes/1`, `/v1/${app}/notes/1`, app],
    [`https://api.${app}.example`, `/v1/${app}/notes?limit=1`, `/v1/${app}/notes?limit=1`, app],
    [`https://api.${app}.example`, `/v1/${app}/notes?`, `/v1/${app}/notes?`, app]
  ]);

  it.each(cases)("names the stable URL at %s%s", async (origin, suffix, resource, app) => {
    const response = await send(`${origin}/.well-known/oauth-protected-resource${suffix}`, {}, null);
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const metadata = await response.json() as Record<string, unknown>;
    expect(metadata).toMatchObject({ resource: `${origin}${resource}`, bearer_methods_supported: ["header"] });
    expect(metadata.scopes_supported).toEqual(
      [...new Set([`${app}:read`, `${app}:write`, "nucleum:read", "nucleum:write"])].sort()
    );
    expect(metadata).not.toHaveProperty("authorization_servers");
    expect(calls).toEqual([]);
  });

  it("keeps a bare question mark in the challenge", async () => {
    const response = await send("https://api.memotron.example/v1/memotron/notes?", {}, null);
    expect(response.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://api.memotron.example/.well-known/oauth-protected-resource/v1/memotron/notes?"'
    );
  });

  it("allows only reads", async () => {
    const response = await send("https://mcp.memotron.example/.well-known/oauth-protected-resource", { method: "POST" });
    expect(response.headers.get("allow")).toBe("GET, HEAD");
    await expectProblem(response, 405, "method_not_allowed");
  });
});

describe("with a real account region", () => {
  it("serves a personal access token until it is revoked", async () => {
    const authority = "https://account-beta.memotron.example";
    const harness = createAccountTestHarness({
      regionId: "beta",
      authority,
      regionLookupStore: lookupStore,
      corsOrigins: [ORIGIN, authority],
      enableRateLimit: false,
      interfaceRouting: { readKeyring: async () => KEYRING }
    });
    regions.beta = harness.app;
    const account = (request: Request) => harness.app.fetch(request);
    const session = await signUpAccount(account, "edge-user@example.test", authority);
    const key = await issueAppKey(account, session, ["memotron:read"]);

    const notes = "https://api.memotron.example/v1/memotron/collections";
    expect((await send(notes, {}, key.secret)).status).toBe(200);
    const tools = await send("https://mcp.memotron.example/mcp/memotron", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
    }, key.secret);
    expect(await tools.json()).toMatchObject({ result: { tools: expect.any(Array) } });

    await account(new Request(`${authority}/auth/api-keys/${key.keyId}`, { method: "DELETE", headers: session }));
    calls = [];
    await expectProblem(await send(notes, {}, key.secret), 401, "unauthenticated");
    expect(calls).toEqual([]);
  });
});
