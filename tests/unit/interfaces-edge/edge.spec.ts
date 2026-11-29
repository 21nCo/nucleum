import { describe, expect, it, vi } from "vitest";
import { parseEdgeConfig } from "../../../services/interfaces-edge/src/config";
import {
  createInterfacesEdge,
  LOOKUP_REGION_DEADLINE_MS,
  LOOKUP_TOTAL_DEADLINE_MS,
  MAX_FORWARDED_BODY_BYTES,
  REGION_CACHE_READ_DEADLINE_MS,
  UNAUTHENTICATED_REGION_DEADLINE_MS
} from "../../../services/interfaces-edge/src/edge";
import type { RegionCache } from "../../../services/interfaces-edge/src/region";

const regions = ["insouth", "useast", "euwest"];
const config = parseEdgeConfig(
  JSON.stringify({
    apps: ["memotron", "nucleum"].map((app) => ({
      app,
      mcpHost: `mcp.${app}.app`,
      apiHost: `api.${app}.app`,
      regions: regions.map((id) => ({ id, authority: `https://account-${id}.${app}.app`, binding: `ACCOUNT_${id.toUpperCase()}` }))
    }))
  })
);

const PAT = "test-personal-access-token";
const METADATA_MCP = "https://mcp.memotron.app/.well-known/oauth-protected-resource/mcp";
const METADATA_MCP_APP = "https://mcp.memotron.app/.well-known/oauth-protected-resource/mcp/memotron";

/** A JWT-shaped token whose payload names `iss`, built at runtime; the edge never verifies its signature. */
function jwtFrom(iss: string): string {
  const payload = Buffer.from(JSON.stringify({ iss, sub: "test-user" })).toString("base64url");
  return ["e30", payload, "test-signature"].join(".");
}

function memoryCache(initial: Record<string, string> = {}) {
  const entries = new Map(Object.entries(initial));
  const cache: RegionCache = {
    get: async (key) => entries.get(key) ?? null,
    put: async (key, regionId) => void entries.set(key, regionId),
    delete: async (key) => void entries.delete(key)
  };
  return { cache, entries };
}

interface Seen {
  region: string;
  url: string;
  method: string;
  headers: Headers;
  body: string;
}

/** Regions answer with `answers[region]` (default: 401 Bearer challenge, as for an unknown token). */
function harness(answers: Record<string, () => Response> = {}, initialCache: Record<string, string> = {}) {
  const seen: Seen[] = [];
  const { cache, entries } = memoryCache(initialCache);
  const handle = createInterfacesEdge({
    config,
    regionCache: cache,
    fetch: async ({ id: region, authority }, request) => {
      expect(new URL(request.url).origin).toBe(authority);
      seen.push({ region, url: request.url, method: request.method, headers: request.headers, body: await request.text() });
      const answer = answers[region];
      if (answer) return answer();
      return Response.json(
        { code: "unauthenticated" },
        { status: 401, headers: { "www-authenticate": 'Bearer realm="memotron"' } }
      );
    }
  });
  return { handle, seen, entries };
}

const ok = () => Response.json({ ok: true });
const rateLimited = () => Response.json({ code: "rate_limited" }, { status: 429 });
const mcpCall = (token: string | null, init: RequestInit = {}, url = "https://mcp.memotron.app/mcp") =>
  new Request(url, {
    method: "POST",
    ...init,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      cookie: "nucleus_session=test-cookie",
      ...(init.headers as Record<string, string> | undefined)
    },
    body: init.body ?? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
  });

describe("interfaces edge: forwarding by token region", () => {
  it("sends a token issued by a region straight there, keeping its auth headers and body", async () => {
    const { handle, seen, entries } = harness({ useast: ok });
    const token = jwtFrom("https://account-useast.memotron.app");

    const response = await handle(mcpCall(token, { headers: { "mcp-protocol-version": "2025-06-18" } }));

    expect(response.status).toBe(200);
    expect(seen.map((call) => call.region)).toEqual(["useast"]);
    expect(seen[0].url).toBe("https://account-useast.memotron.app/mcp/memotron");
    expect(seen[0].headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(seen[0].headers.get("mcp-protocol-version")).toBe("2025-06-18");
    expect(seen[0].headers.get("cookie")).toBeNull();
    expect(JSON.parse(seen[0].body)).toMatchObject({ method: "tools/list" });
    expect(entries.size).toBe(0);
  });

  it("does not try other regions when the issuing region rejects the token", async () => {
    const { handle, seen } = harness({});
    const response = await handle(mcpCall(jwtFrom("https://account-euwest.nucleum.app")));

    expect(response.status).toBe(401);
    expect(seen.map((call) => call.region)).toEqual(["euwest"]);
    expect(response.headers.get("www-authenticate")).toBe(`Bearer realm="memotron", resource_metadata="${METADATA_MCP}"`);
  });

  it("passes the issuing region's rate limit through without trying other regions", async () => {
    const { handle, seen, entries } = harness({ insouth: rateLimited, useast: ok });
    const response = await handle(mcpCall(jwtFrom("https://account-insouth.memotron.app")));

    expect(response.status).toBe(429);
    expect(seen.map((call) => call.region)).toEqual(["insouth"]);
    expect(entries.size).toBe(0);
  });

  it("looks the region up when the issuer is not a configured region", async () => {
    const { handle, seen } = harness({ euwest: ok });
    const response = await handle(mcpCall(jwtFrom("https://evil.example")));

    expect(response.status).toBe(200);
    expect(seen.map((call) => call.region)).toEqual(["insouth", "useast", "euwest"]);
  });
});

describe("interfaces edge: forwarding by region lookup", () => {
  it("finds an opaque token's region, replays the request unchanged and remembers the region", async () => {
    const { handle, seen, entries } = harness({ useast: ok });
    const request = new Request("https://api.memotron.app/v1/memotron/nodes?limit=5&sort=-createdAt", {
      method: "POST",
      headers: { authorization: `Bearer ${PAT}`, "idempotency-key": "test-idempotency-key", "content-type": "application/json" },
      body: JSON.stringify({ label: "test" })
    });

    const response = await handle(request);

    expect(response.status).toBe(200);
    expect(seen.map((call) => call.region)).toEqual(["insouth", "useast"]);
    for (const call of seen) {
      expect(new URL(call.url).pathname + new URL(call.url).search).toBe("/v1/memotron/nodes?limit=5&sort=-createdAt");
      expect(call.headers.get("authorization")).toBe(`Bearer ${PAT}`);
      expect(call.headers.get("idempotency-key")).toBe("test-idempotency-key");
      expect(call.body).toBe(JSON.stringify({ label: "test" }));
    }
    expect([...entries.values()]).toEqual(["useast"]);
    expect([...entries.keys()][0]).toMatch(/^[0-9a-f]{64}$/);
    expect([...entries.keys()][0]).not.toContain(PAT);

    seen.length = 0;
    expect((await handle(mcpCall(PAT))).status).toBe(200);
    expect(seen.map((call) => call.region)).toEqual(["useast"]);
  });

  it("drops a cached region that rejects the token and looks again", async () => {
    const first = harness({ euwest: ok });
    await first.handle(mcpCall(PAT));
    const key = [...first.entries.keys()][0];

    const { handle, seen, entries } = harness({ insouth: ok }, { [key]: "euwest" });
    const response = await handle(mcpCall(PAT));

    expect(response.status).toBe(200);
    expect(seen.map((call) => call.region)).toEqual(["euwest", "insouth"]);
    expect(entries.get(key)).toBe("insouth");
  });

  it("answers with the last rejection, pointing at the stable metadata, when no region knows the token", async () => {
    const { handle, seen, entries } = harness({});
    const response = await handle(mcpCall(PAT));

    expect(response.status).toBe(401);
    expect(seen).toHaveLength(3);
    expect(response.headers.get("www-authenticate")).toBe(`Bearer realm="memotron", resource_metadata="${METADATA_MCP}"`);
    expect(entries.size).toBe(0);
  });

  it("prefers a region's server error over other regions' rejections and caches neither", async () => {
    const { handle, entries } = harness({ useast: () => new Response("unavailable", { status: 503 }) });
    const response = await handle(mcpCall(PAT));

    expect(response.status).toBe(503);
    expect(entries.size).toBe(0);
  });

  it("keeps looking past a region's rate limit, caching only the region that accepts the token", async () => {
    const { handle, seen, entries } = harness({ insouth: rateLimited, euwest: ok });
    const response = await handle(mcpCall(PAT));

    expect(response.status).toBe(200);
    expect(seen.map((call) => call.region)).toEqual(["insouth", "useast", "euwest"]);
    expect([...entries.values()]).toEqual(["euwest"]);
  });

  it("answers with a region's rate limit, uncached, when no region accepts the token", async () => {
    const { handle, entries } = harness({ useast: rateLimited });
    const response = await handle(mcpCall(PAT));

    expect(response.status).toBe(429);
    expect(entries.size).toBe(0);
  });

  it("passes the cached region's rate limit through without trying other regions", async () => {
    const first = harness({ useast: ok });
    await first.handle(mcpCall(PAT));
    const key = [...first.entries.keys()][0];

    const { handle, seen, entries } = harness({ useast: rateLimited, insouth: ok }, { [key]: "useast" });
    const response = await handle(mcpCall(PAT));

    expect(response.status).toBe(429);
    expect(seen.map((call) => call.region)).toEqual(["useast"]);
    expect(entries.get(key)).toBe("useast");
  });

  it("answers 502 when a region cannot be reached and no other region knows the token", async () => {
    const { handle } = harness({
      insouth: () => {
        throw new TypeError("network");
      }
    });
    const response = await handle(mcpCall(PAT));

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "region_unavailable" });
  });

  it("caches a missing-scope 403 but not an answer that can come before authentication", async () => {
    const scope = harness({
      insouth: () =>
        Response.json({}, { status: 403, headers: { "www-authenticate": 'Bearer realm="memotron", error="insufficient_scope"' } })
    });
    const forbidden = await scope.handle(mcpCall(PAT));
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("www-authenticate")).toContain(`resource_metadata="${METADATA_MCP}"`);
    expect([...scope.entries.values()]).toEqual(["insouth"]);

    const notFound = harness({ insouth: () => Response.json({ code: "not_found" }, { status: 404 }) });
    expect((await notFound.handle(mcpCall(PAT))).status).toBe(404);
    expect(notFound.entries.size).toBe(0);
  });

  it("refuses a body too large to replay without calling a region", async () => {
    const { handle, seen } = harness({ insouth: ok });
    const response = await handle(mcpCall(PAT, { body: "x".repeat(MAX_FORWARDED_BODY_BYTES + 1) }));

    expect(response.status).toBe(413);
    expect(seen).toHaveLength(0);
  });
});

describe("interfaces edge: unauthenticated and metadata requests", () => {
  const mcpMetadata = (resource: string) => ({
    resource,
    bearer_methods_supported: ["header"],
    scopes_supported: ["memotron:read", "memotron:write", "nucleum:read", "nucleum:write"],
    resource_name: "Memotron MCP server"
  });

  it("serves MCP protected resource metadata naming the stable URL without a token or a region", async () => {
    const { handle, seen } = harness();
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const response = await handle(new Request(`https://mcp.memotron.app${path}`));
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(await response.json()).toEqual(mcpMetadata("https://mcp.memotron.app/mcp"));
    }
    expect(seen).toHaveLength(0);
  });

  it("serves the app MCP path's own metadata, and its challenges point there", async () => {
    const { handle, seen } = harness();
    const metadata = await handle(new Request(METADATA_MCP_APP));
    expect(metadata.status).toBe(200);
    expect(await metadata.json()).toEqual(mcpMetadata("https://mcp.memotron.app/mcp/memotron"));
    expect(seen).toHaveLength(0);

    const appPath = await handle(mcpCall(PAT, {}, "https://mcp.memotron.app/mcp/memotron"));
    expect(appPath.status).toBe(401);
    expect(appPath.headers.get("www-authenticate")).toBe(`Bearer realm="memotron", resource_metadata="${METADATA_MCP_APP}"`);
    expect(seen.every((call) => new URL(call.url).pathname === "/mcp/memotron")).toBe(true);

    const barePath = await handle(mcpCall(PAT));
    expect(barePath.headers.get("www-authenticate")).toBe(`Bearer realm="memotron", resource_metadata="${METADATA_MCP}"`);
  });

  it("serves API metadata for the app's stable API root", async () => {
    const { handle, seen } = harness();
    const response = await handle(new Request("https://api.nucleum.app/.well-known/oauth-protected-resource/v1/nucleum"));

    expect(await response.json()).toMatchObject({
      resource: "https://api.nucleum.app/v1/nucleum",
      scopes_supported: ["nucleum:read", "nucleum:write"],
      resource_name: "Nucleum API"
    });
    const head = await handle(new Request("https://api.nucleum.app/.well-known/oauth-protected-resource", { method: "HEAD" }));
    expect(head.status).toBe(200);
    const post = await handle(new Request("https://api.nucleum.app/.well-known/oauth-protected-resource", { method: "POST" }));
    expect(post.status).toBe(405);
    expect(seen).toHaveLength(0);
  });

  it("sends a token-less browser request to the first region, keeping its CORS headers and naming the stable metadata", async () => {
    const corsHeaders = {
      "access-control-allow-origin": "https://web.memotron.app",
      "access-control-allow-credentials": "true",
      "access-control-expose-headers": "www-authenticate"
    };
    const { handle, seen, entries } = harness({
      insouth: () =>
        Response.json(
          { code: "unauthenticated" },
          { status: 401, headers: { ...corsHeaders, "www-authenticate": 'Bearer realm="memotron"' } }
        )
    });
    for (const authorization of [undefined, "Basic test-basic-credentials"]) {
      const headers: Record<string, string> = { origin: "https://web.memotron.app" };
      if (authorization) headers.authorization = authorization;
      const response = await handle(mcpCall(null, { headers }));
      expect(response.status).toBe(401);
      expect(response.headers.get("access-control-allow-origin")).toBe("https://web.memotron.app");
      expect(response.headers.get("access-control-expose-headers")).toBe("www-authenticate");
      expect(response.headers.get("www-authenticate")).toBe(`Bearer realm="memotron", resource_metadata="${METADATA_MCP}"`);
    }
    expect(seen.map((call) => call.region)).toEqual(["insouth", "insouth"]);
    expect(seen[0].headers.get("origin")).toBe("https://web.memotron.app");
    expect(entries.size).toBe(0);
  });

  it("lets the first region answer a token-less GET of the MCP endpoint with its 405", async () => {
    const { handle, seen } = harness({
      insouth: () => Response.json({ code: "method_not_allowed" }, { status: 405, headers: { allow: "POST" } })
    });
    const response = await handle(new Request("https://mcp.memotron.app/mcp", { method: "GET" }));

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
    expect(seen.map((call) => [call.region, call.method])).toEqual([["insouth", "GET"]]);
  });

  it("sends every CORS preflight, even one carrying a token, to the first region without looking up or caching", async () => {
    const { handle, seen, entries } = harness({
      insouth: () => new Response(null, { status: 204 }),
      useast: () => new Response(null, { status: 204 })
    });
    for (const headers of [{}, { authorization: `Bearer ${PAT}` }, { authorization: `Bearer ${jwtFrom("https://account-useast.memotron.app")}` }]) {
      const response = await handle(new Request("https://api.memotron.app/v1/memotron/nodes", { method: "OPTIONS", headers }));
      expect(response.status).toBe(204);
    }
    expect(seen.map((call) => [call.region, call.method])).toEqual([
      ["insouth", "OPTIONS"],
      ["insouth", "OPTIONS"],
      ["insouth", "OPTIONS"]
    ]);
    expect(entries.size).toBe(0);
  });

  it("points a nested API path's challenge at metadata whose resource is that exact URL", async () => {
    const { handle } = harness();
    const url = "https://api.memotron.app/v1/memotron/nodes";
    for (const headers of [{}, { authorization: `Bearer ${PAT}` }]) {
      const response = await handle(new Request(url, { headers }));
      expect(response.status).toBe(401);
      const challenge = response.headers.get("www-authenticate") ?? "";
      const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
      expect(metadataUrl).toBe("https://api.memotron.app/.well-known/oauth-protected-resource/v1/memotron/nodes");
      const metadata = await handle(new Request(metadataUrl ?? ""));
      expect(metadata.status).toBe(200);
      expect(await metadata.json()).toMatchObject({ resource: url, resource_name: "Memotron API" });
    }
  });

  it("serves no metadata for paths outside the host's resources", async () => {
    const { handle, seen } = harness();
    for (const url of [
      "https://api.memotron.app/.well-known/oauth-protected-resource/v1/nucleum/nodes",
      "https://api.memotron.app/.well-known/oauth-protected-resource/v1/memotronx",
      "https://mcp.memotron.app/.well-known/oauth-protected-resource/mcp/memotron/nodes"
    ]) {
      expect((await handle(new Request(url))).status, url).toBe(404);
    }
    expect(seen).toHaveLength(0);
  });

  it("abandons a region that stalls on a token-less request or preflight and asks the next one", async () => {
    vi.useFakeTimers();
    try {
      const aborted: string[] = [];
      const { cache, entries } = memoryCache();
      const handle = createInterfacesEdge({
        config,
        regionCache: cache,
        fetch: async ({ id }, request) => {
          if (id !== "insouth") return new Response(null, { status: 204, headers: { "x-region": id } });
          return new Promise<Response>((_, reject) => {
            request.signal.addEventListener("abort", () => {
              aborted.push(request.method);
              reject(request.signal.reason);
            });
          });
        }
      });
      for (const init of [{ method: "OPTIONS" }, { method: "POST", body: "{}" }]) {
        const pending = handle(new Request("https://mcp.memotron.app/mcp", init));
        await vi.advanceTimersByTimeAsync(UNAUTHENTICATED_REGION_DEADLINE_MS);
        const response = await pending;
        expect(response.status).toBe(204);
        expect(response.headers.get("x-region")).toBe("useast");
      }
      expect(aborted).toEqual(["OPTIONS", "POST"]);
      expect(entries.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wait for a failed region's body to be discarded before answering", async () => {
    const stuckFailure = () =>
      new Response(new ReadableStream({ cancel: () => new Promise<void>(() => undefined) }), { status: 503 });
    const { handle, seen } = harness({
      insouth: stuckFailure,
      useast: stuckFailure,
      euwest: () => new Response(null, { status: 204 })
    });
    const response = await handle(new Request("https://api.memotron.app/v1/memotron/nodes", { method: "OPTIONS" }));
    expect(response.status).toBe(204);
    expect(seen.map((call) => call.region)).toEqual(["insouth", "useast", "euwest"]);
  });

  it("tries later regions when the first cannot answer a preflight, keeping the cache untouched", async () => {
    const corsHeaders = { "access-control-allow-origin": "https://web.memotron.app", "access-control-allow-methods": "GET" };
    const { handle, seen, entries } = harness({
      insouth: () => {
        throw new TypeError("network");
      },
      useast: () => Response.json({ code: "unavailable" }, { status: 503 }),
      euwest: () => new Response(null, { status: 204, headers: corsHeaders })
    });
    for (const headers of [{ origin: "https://web.memotron.app" }, { origin: "https://web.memotron.app", authorization: `Bearer ${PAT}` }]) {
      const response = await handle(new Request("https://api.memotron.app/v1/memotron/nodes", { method: "OPTIONS", headers }));
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe("https://web.memotron.app");
    }
    expect(seen.map((call) => call.region)).toEqual(["insouth", "useast", "euwest", "insouth", "useast", "euwest"]);
    expect(entries.size).toBe(0);
  });

  it("tries later regions for a token-less request, but keeps the first definitive answer", async () => {
    const failing = harness({ insouth: () => Response.json({ code: "unavailable" }, { status: 503 }) });
    const challenged = await failing.handle(mcpCall(null));
    expect(challenged.status).toBe(401);
    expect(challenged.headers.get("www-authenticate")).toBe(`Bearer realm="memotron", resource_metadata="${METADATA_MCP}"`);
    expect(failing.seen.map((call) => call.region)).toEqual(["insouth", "useast"]);
    expect(failing.entries.size).toBe(0);

    const denying = harness({ insouth: () => new Response(null, { status: 403 }), useast: () => new Response(null, { status: 204 }) });
    const denied = await denying.handle(
      new Request("https://api.memotron.app/v1/memotron", { method: "OPTIONS", headers: { origin: "https://elsewhere.example" } })
    );
    expect(denied.status).toBe(403);
    expect(denying.seen.map((call) => call.region)).toEqual(["insouth"]);
  });

  it("answers with the first region's failure when no region can answer a preflight", async () => {
    const { handle, seen, entries } = harness({
      insouth: () => Response.json({ code: "first" }, { status: 503 }),
      useast: () => {
        throw new TypeError("network");
      },
      euwest: () => Response.json({ code: "last" }, { status: 500 })
    });
    const response = await handle(new Request("https://mcp.memotron.app/mcp", { method: "OPTIONS" }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "first" });
    expect(seen.map((call) => call.region)).toEqual(["insouth", "useast", "euwest"]);
    expect(entries.size).toBe(0);
  });

  it("replaces a regional resource_metadata with the stable one", async () => {
    const { handle } = harness({
      insouth: () =>
        Response.json({}, {
          status: 401,
          headers: {
            "www-authenticate":
              'Bearer resource_metadata="https://account-insouth.memotron.app/.well-known/oauth-protected-resource", realm="memotron"'
          }
        })
    });
    const response = await handle(mcpCall(null));
    expect(response.headers.get("www-authenticate")).toBe(`Bearer realm="memotron", resource_metadata="${METADATA_MCP}"`);
  });

  it("serves nothing outside the host's app paths", async () => {
    const { handle, seen } = harness({ insouth: ok });
    const auth = { authorization: `Bearer ${PAT}` };
    const paths = [
      "https://mcp.memotron.app/mcp/nucleum",
      "https://mcp.memotron.app/v1/memotron/nodes",
      "https://mcp.memotron.app/.well-known/oauth-protected-resource/mcp/nucleum",
      "https://api.memotron.app/v1/nucleum/nodes",
      "https://api.memotron.app/v1/memotronx",
      "https://api.memotron.app/account/n/action",
      "https://api.memotron.app/.well-known/oauth-protected-resource/mcp",
      "https://account-insouth.memotron.app/v1/memotron/nodes"
    ];
    for (const url of paths) {
      expect((await handle(new Request(url, { headers: auth }))).status, url).toBe(404);
    }
    expect(seen).toHaveLength(0);
  });
});

describe("interfaces edge: challenges only name metadata for the exact URL", () => {
  const regionalChallenge = (status: number, params: string) => () =>
    Response.json({ code: "unauthenticated" }, { status, headers: { "www-authenticate": `Bearer ${params}` } });
  const resourceMetadataOf = (response: Response) =>
    /resource_metadata="([^"]+)"/.exec(response.headers.get("www-authenticate") ?? "")?.[1];

  it("omits resource_metadata for a URL with a query, on every dispatch path, removing the regional one", async () => {
    const regional = 'realm="memotron", resource_metadata="https://account-useast.memotron.app/.well-known/oauth-protected-resource"';
    const { handle } = harness({ useast: regionalChallenge(401, regional) });
    const jwt = jwtFrom("https://account-useast.memotron.app");
    for (const url of [
      "https://api.memotron.app/v1/memotron/nodes?limit=5",
      "https://api.memotron.app/v1/memotron?",
      "https://mcp.memotron.app/mcp?x=1",
      "https://mcp.memotron.app/mcp/memotron?x=1"
    ]) {
      for (const authorization of [null, `Bearer ${PAT}`, `Bearer ${jwt}`]) {
        const response = await handle(new Request(url, { method: "POST", body: "{}", headers: authorization ? { authorization } : {} }));
        expect(response.status, url).toBe(401);
        const challenge = response.headers.get("www-authenticate") ?? "";
        expect(challenge, `${url} ${authorization}`).toMatch(/^Bearer\b/);
        expect(challenge, `${url} ${authorization}`).not.toContain("resource_metadata");
      }
    }
  });

  it("omits resource_metadata from a missing-scope 403 for a URL with a query", async () => {
    const jwt = jwtFrom("https://account-useast.memotron.app");
    const { handle } = harness({ useast: regionalChallenge(403, 'error="insufficient_scope", scope="memotron:write"') });
    const response = await handle(
      new Request("https://api.memotron.app/v1/memotron/nodes?limit=5", { method: "POST", body: "{}", headers: { authorization: `Bearer ${jwt}` } })
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("www-authenticate")).toBe('Bearer error="insufficient_scope", scope="memotron:write"');
  });

  it("names metadata whose resource is the exact URL for every query-less resource it challenges", async () => {
    const { handle } = harness();
    const jwt = jwtFrom("https://account-useast.memotron.app");
    for (const url of ["https://api.memotron.app/v1/memotron/nodes/node-1", "https://mcp.memotron.app/mcp", "https://mcp.memotron.app/mcp/memotron"]) {
      for (const authorization of [null, `Bearer ${PAT}`, `Bearer ${jwt}`]) {
        const response = await handle(new Request(url, { method: "POST", body: "{}", headers: authorization ? { authorization } : {} }));
        const metadataUrl = resourceMetadataOf(response);
        expect(metadataUrl, `${url} ${authorization}`).toBeDefined();
        const metadata = await handle(new Request(metadataUrl ?? ""));
        expect(metadata.status).toBe(200);
        expect((await metadata.json()).resource).toBe(url);
      }
    }
  });

  it("serves no metadata for a malformed API path and names none in its challenge", async () => {
    const { handle } = harness();
    for (const path of ["/v1/memotron/nodes/", "/v1/memotron//nodes", "/v1/memotron/", "/v1/memotron/nodes/%2e", "/v1/memotron/nodes/%ZZ", "/v1/memotron/nodes/%FF"]) {
      const metadata = await handle(new Request(`https://api.memotron.app/.well-known/oauth-protected-resource${path}`));
      expect(metadata.status, path).toBe(404);
    }
    for (const path of ["/v1/memotron/nodes/", "/v1/memotron//nodes"]) {
      const response = await handle(new Request(`https://api.memotron.app${path}`));
      expect(response.status, path).toBe(401);
      expect(resourceMetadataOf(response), path).toBeUndefined();
    }
  });
});

describe("interfaces edge: region lookup with a stalled region", () => {
  const never = () => new Promise<Response>(() => undefined);
  const after = (ms: number, response: () => Response) =>
    new Promise<Response>((resolve) => setTimeout(() => resolve(response()), ms));
  const rejection = () => Response.json({ code: "unauthenticated" }, { status: 401, headers: { "www-authenticate": 'Bearer realm="memotron"' } });

  async function tokenKey(): Promise<string> {
    const first = harness({ insouth: ok });
    await first.handle(mcpCall(PAT));
    return [...first.entries.keys()][0];
  }

  function stalledHarness(
    answers: Record<string, () => Promise<Response>>,
    initialCache: Record<string, string> = {},
    cacheOverrides: Partial<RegionCache> = {}
  ) {
    const sent: string[] = [];
    const aborted: string[] = [];
    const kept: Promise<unknown>[] = [];
    const { cache, entries } = memoryCache(initialCache);
    const handle = createInterfacesEdge({
      config,
      regionCache: { ...cache, ...cacheOverrides },
      waitUntil: (work) => void kept.push(work),
      fetch: async ({ id }, request) => {
        sent.push(id);
        request.signal.addEventListener("abort", () => aborted.push(id));
        return (answers[id] ?? (async () => rejection()))();
      }
    });
    return { handle, sent, aborted, entries, kept };
  }

  /** Real event-loop turns let the token digest finish; fake time then moves in small steps until `done`. */
  async function advanceUntil(done: () => boolean): Promise<number> {
    const started = Date.now();
    for (let step = 0; step < 1000 && !done(); step++) {
      await new Promise((resolve) => setImmediate(resolve));
      if (!done()) await vi.advanceTimersByTimeAsync(100);
    }
    return Date.now() - started;
  }

  async function settle(pending: Promise<Response>): Promise<{ response: Response; elapsed: number }> {
    let response: Response | undefined;
    void pending.then((value) => (response = value));
    const elapsed = await advanceUntil(() => response !== undefined);
    if (!response) throw new Error("The edge did not answer.");
    return { response, elapsed };
  }

  const useStepTimers = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

  it("asks the next region when one stalls, answering from the token's home and caching it", async () => {
    const key = await tokenKey();
    useStepTimers();
    try {
      const { handle, sent, aborted, entries } = stalledHarness({ insouth: never, useast: async () => ok() });
      const { response, elapsed } = await settle(handle(mcpCall(PAT)));
      expect(response.status).toBe(200);
      expect(elapsed).toBeLessThanOrEqual(LOOKUP_REGION_DEADLINE_MS + 100);
      expect(sent).toEqual(["insouth", "useast"]);
      expect(aborted).toEqual([]);
      expect(entries.get(key)).toBe("useast");
    } finally {
      vi.useRealTimers();
    }
  });

  it("never resends to a slow home region, and returns its answer when every other region rejects the token", async () => {
    const key = await tokenKey();
    useStepTimers();
    try {
      const { handle, sent, aborted, entries } = stalledHarness({ insouth: () => after(LOOKUP_REGION_DEADLINE_MS * 2, ok) });
      const { response } = await settle(handle(mcpCall(PAT)));
      expect(response.status).toBe(200);
      expect(sent).toEqual(["insouth", "useast", "euwest"]);
      expect(aborted).toEqual([]);
      expect(entries.get(key)).toBe("insouth");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a slow cached region cached, and replaces it only when another region proves the token", async () => {
    const key = await tokenKey();
    useStepTimers();
    try {
      const slowHome = stalledHarness({ euwest: () => after(LOOKUP_REGION_DEADLINE_MS * 2, ok) }, { [key]: "euwest" });
      const { response: fromHome } = await settle(slowHome.handle(mcpCall(PAT)));
      expect(fromHome.status).toBe(200);
      expect(slowHome.sent).toEqual(["euwest", "insouth", "useast"]);
      expect(slowHome.entries.get(key)).toBe("euwest");

      const moved = stalledHarness({ euwest: never, insouth: async () => ok() }, { [key]: "euwest" });
      const { response: fromNewHome } = await settle(moved.handle(mcpCall(PAT)));
      expect(fromNewHome.status).toBe(200);
      expect(moved.sent).toEqual(["euwest", "insouth"]);
      expect(moved.entries.get(key)).toBe("insouth");
    } finally {
      vi.useRealTimers();
    }
  });

  it("discards the late answer of a region it stopped waiting for", async () => {
    useStepTimers();
    try {
      let cancelled = false;
      const late = () => new Response(new ReadableStream({ cancel: () => void (cancelled = true) }), { status: 401, headers: { "www-authenticate": "Bearer" } });
      const { handle } = stalledHarness({ insouth: () => after(LOOKUP_REGION_DEADLINE_MS * 3, late), useast: async () => ok() });
      const { response } = await settle(handle(mcpCall(PAT)));
      expect(response.status).toBe(200);
      expect(cancelled).toBe(false);
      await advanceUntil(() => cancelled);
      expect(cancelled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds the wait when every other region rejects the token, never calling the token unknown", async () => {
    const key = await tokenKey();
    useStepTimers();
    try {
      const { handle, sent, aborted, entries } = stalledHarness({ insouth: never });
      const { response, elapsed } = await settle(handle(mcpCall(PAT)));
      expect(response.status).toBe(504);
      expect(response.headers.get("www-authenticate")).toBeNull();
      expect(elapsed).toBeLessThanOrEqual(LOOKUP_TOTAL_DEADLINE_MS + 100);
      expect(sent).toEqual(["insouth", "useast", "euwest"]);
      expect(aborted).toEqual([]);
      expect(entries.has(key)).toBe(false);

      const failing = stalledHarness({ insouth: never, euwest: async () => Response.json({ code: "unavailable" }, { status: 503 }) });
      const { response: failure } = await settle(failing.handle(mcpCall(PAT)));
      expect(failure.status).toBe(504);
      expect(failing.sent).toEqual(["insouth", "useast", "euwest"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns a slow region's answer as soon as it arrives, while later regions are still being asked", async () => {
    const key = await tokenKey();
    useStepTimers();
    try {
      const created = () => Response.json({ id: "node-1" }, { status: 201 });
      const { handle, sent, entries } = stalledHarness(
        { euwest: () => after(LOOKUP_REGION_DEADLINE_MS + 1_000, created), insouth: never, useast: never },
        { [key]: "euwest" }
      );
      const { response, elapsed } = await settle(handle(mcpCall(PAT)));
      expect(response.status).toBe(201);
      expect(elapsed).toBeLessThanOrEqual(LOOKUP_REGION_DEADLINE_MS + 1_100);
      expect(sent).toEqual(["euwest", "insouth"]);
      expect(entries.get(key)).toBe("euwest");
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds a later region's answer that could come before authentication while the home region is still serving", async () => {
    const key = await tokenKey();
    useStepTimers();
    try {
      const created = () => Response.json({ id: "node-1" }, { status: 201 });
      const notFound = async () => Response.json({ code: "not_found" }, { status: 404 });
      const cachedHome = stalledHarness({ euwest: () => after(LOOKUP_REGION_DEADLINE_MS + 2_000, created), insouth: notFound }, { [key]: "euwest" });
      const { response: fromCached } = await settle(cachedHome.handle(mcpCall(PAT)));
      expect(fromCached.status).toBe(201);
      expect(cachedHome.sent).toEqual(["euwest", "insouth", "useast"]);
      expect(cachedHome.entries.get(key)).toBe("euwest");

      const coldHome = stalledHarness({ insouth: () => after(LOOKUP_REGION_DEADLINE_MS + 2_000, created), useast: notFound });
      const { response: fromCold } = await settle(coldHome.handle(mcpCall(PAT)));
      expect(fromCold.status).toBe(201);
      expect(coldHome.sent).toEqual(["insouth", "useast", "euwest"]);
      expect(coldHome.entries.get(key)).toBe("insouth");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the configured order: an earlier region's authenticated or rate-limited answer beats a later one", async () => {
    useStepTimers();
    try {
      const conflict = () => Response.json({ code: "idempotency_in_progress" }, { status: 409, headers: { "retry-after": "1" } });
      const authenticated = stalledHarness({ insouth: () => after(LOOKUP_REGION_DEADLINE_MS + 2_000, conflict), useast: never });
      const { response: first } = await settle(authenticated.handle(mcpCall(PAT)));
      expect(first.status).toBe(409);
      expect(first.headers.get("retry-after")).toBe("1");

      const limited = () => Response.json({ code: "rate_limited" }, { status: 429, headers: { "retry-after": "7" } });
      const ordered = stalledHarness({
        insouth: () => after(LOOKUP_REGION_DEADLINE_MS + 2_000, limited),
        useast: async () => Response.json({ code: "unavailable" }, { status: 503 })
      });
      const { response: second } = await settle(ordered.handle(mcpCall(PAT)));
      expect(second.status).toBe(429);
      expect(second.headers.get("retry-after")).toBe("7");
      expect(ordered.sent).toEqual(["insouth", "useast", "euwest"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not let a stalled region cache hold the lookup back, and keeps pending work alive after answering", async () => {
    useStepTimers();
    try {
      const stalledCache = { get: () => new Promise<string | null>(() => undefined), put: () => new Promise<void>(() => undefined) };
      const { handle, sent, kept } = stalledHarness({ insouth: never, useast: async () => ok() }, {}, stalledCache);
      const { response, elapsed } = await settle(handle(mcpCall(PAT)));
      expect(response.status).toBe(200);
      expect(elapsed).toBeLessThanOrEqual(REGION_CACHE_READ_DEADLINE_MS + LOOKUP_REGION_DEADLINE_MS + 100);
      expect(sent).toEqual(["insouth", "useast"]);
      expect(kept).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
