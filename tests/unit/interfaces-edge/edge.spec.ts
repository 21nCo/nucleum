import { describe, expect, it, vi } from "vitest";
import { parseEdgeConfig } from "../../../services/interfaces-edge/src/config";
import {
  createInterfacesEdge,
  LOOKUP_PROBE_DEADLINE_MS,
  MAX_FORWARDED_BODY_BYTES,
  REGION_ANSWER_DEADLINE_MS,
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

const pong = () => Response.json({ jsonrpc: "2.0", id: "interfaces-edge-probe", result: {} });
const rejectedProbe = () => Response.json({ code: "unauthenticated" }, { status: 401, headers: { "www-authenticate": 'Bearer realm="memotron"' } });
const isProbe = (body: string) => body.includes('"interfaces-edge-probe"');

/**
 * Regions answer requests with `answers[region]` (default: 401 Bearer challenge,
 * as for an unknown token) and token probes with `probes[region]` (default: a
 * pong where `answers` has the region, else the same 401). `seen` holds the
 * requests, `probed` the probes.
 */
function harness(
  answers: Record<string, () => Response> = {},
  initialCache: Record<string, string> = {},
  probes: Record<string, () => Response> = {}
) {
  const seen: Seen[] = [];
  const probed: Seen[] = [];
  const { cache, entries } = memoryCache(initialCache);
  const handle = createInterfacesEdge({
    config,
    regionCache: cache,
    fetch: async ({ id: region, authority }, request) => {
      expect(new URL(request.url).origin).toBe(authority);
      const call = { region, url: request.url, method: request.method, headers: request.headers, body: await request.text() };
      if (isProbe(call.body)) {
        probed.push(call);
        const probe = probes[region] ?? (answers[region] ? pong : undefined);
        if (probe) return probe();
      } else {
        seen.push(call);
      }
      const answer = isProbe(call.body) ? undefined : answers[region];
      if (answer) return answer();
      return Response.json(
        { code: "unauthenticated" },
        { status: 401, headers: { "www-authenticate": 'Bearer realm="memotron"' } }
      );
    }
  });
  return { handle, seen, probed, entries };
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
    const { handle, seen, probed } = harness({ euwest: ok });
    const response = await handle(mcpCall(jwtFrom("https://evil.example")));

    expect(response.status).toBe(200);
    expect(probed.map((call) => call.region)).toEqual(["insouth", "useast", "euwest"]);
    expect(seen.map((call) => call.region)).toEqual(["euwest"]);
  });
});

describe("interfaces edge: forwarding by region lookup", () => {
  it("finds an opaque token's region with a probe, sends the request there once, unchanged, and remembers the region", async () => {
    const { handle, seen, probed, entries } = harness({ useast: ok });
    const request = new Request("https://api.memotron.app/v1/memotron/nodes?limit=5&sort=-createdAt", {
      method: "POST",
      headers: {
        authorization: `Bearer ${PAT}`,
        "idempotency-key": "test-idempotency-key",
        "content-type": "application/json",
        origin: "https://app.example",
        cookie: "nucleus_session=test-cookie",
        "cf-connecting-ip": "192.0.2.1"
      },
      body: JSON.stringify({ label: "test" })
    });

    const response = await handle(request);

    expect(response.status).toBe(200);
    expect(probed.map((call) => call.region)).toEqual(["insouth", "useast", "euwest"]);
    for (const call of probed) {
      expect(call.method).toBe("POST");
      expect(new URL(call.url).pathname).toBe("/mcp/memotron");
      expect(JSON.parse(call.body)).toEqual({ jsonrpc: "2.0", id: "interfaces-edge-probe", method: "ping" });
      expect([...call.headers.keys()].sort()).toEqual(["accept", "authorization", "cf-connecting-ip", "content-type", "origin"]);
      expect(call.headers.get("authorization")).toBe(`Bearer ${PAT}`);
    }
    expect(seen).toHaveLength(1);
    expect(seen[0].region).toBe("useast");
    expect(new URL(seen[0].url).pathname + new URL(seen[0].url).search).toBe("/v1/memotron/nodes?limit=5&sort=-createdAt");
    expect(seen[0].headers.get("authorization")).toBe(`Bearer ${PAT}`);
    expect(seen[0].headers.get("idempotency-key")).toBe("test-idempotency-key");
    expect(seen[0].body).toBe(JSON.stringify({ label: "test" }));
    expect([...entries.values()]).toEqual(["useast"]);
    expect([...entries.keys()][0]).toMatch(/^[0-9a-f]{64}$/);
    expect([...entries.keys()][0]).not.toContain(PAT);

    seen.length = 0;
    probed.length = 0;
    expect((await handle(mcpCall(PAT))).status).toBe(200);
    expect(seen.map((call) => call.region)).toEqual(["useast"]);
    expect(probed).toHaveLength(0);
  });

  it("probes the other regions only when the cached region rejects the token, then sends once to the region that proves it", async () => {
    const first = harness({ euwest: ok });
    await first.handle(mcpCall(PAT));
    const key = [...first.entries.keys()][0];

    const { handle, seen, probed, entries } = harness({ insouth: ok }, { [key]: "euwest" });
    const response = await handle(mcpCall(PAT));

    expect(response.status).toBe(200);
    expect(seen.map((call) => call.region)).toEqual(["euwest", "insouth"]);
    expect(probed.map((call) => call.region)).toEqual(["insouth", "useast"]);
    expect(entries.get(key)).toBe("insouth");
  });

  it("sends a token no region knows once, to the first region, and returns its rejection with the stable metadata", async () => {
    const { handle, seen, probed, entries } = harness({});
    const response = await handle(mcpCall(PAT));

    expect(response.status).toBe(401);
    expect(probed).toHaveLength(3);
    expect(seen.map((call) => call.region)).toEqual(["insouth"]);
    expect(response.headers.get("www-authenticate")).toBe(`Bearer realm="memotron", resource_metadata="${METADATA_MCP}"`);
    expect(entries.size).toBe(0);
  });

  it("sends the request once to the only region whose probe failed when every other region rejects the token, caching nothing", async () => {
    for (const failure of [() => new Response("unavailable", { status: 503 }), rateLimited]) {
      const { handle, seen, entries } = harness({ useast: () => Response.json({ created: true }, { status: 201 }) }, {}, { useast: failure });
      const response = await handle(mcpCall(PAT));

      expect(response.status).toBe(201);
      expect(seen.map((call) => call.region)).toEqual(["useast"]);
      expect(entries.size).toBe(0);
    }
  });

  it("looks past a region whose probe is rate limited, sending to and caching only the region that proves the token", async () => {
    const { handle, seen, entries } = harness({ euwest: ok }, {}, { insouth: rateLimited });
    const response = await handle(mcpCall(PAT));

    expect(response.status).toBe(200);
    expect(seen.map((call) => call.region)).toEqual(["euwest"]);
    expect([...entries.values()]).toEqual(["euwest"]);
  });

  it("passes the cached region's answer through, rate limit or server error, without asking any other region", async () => {
    const first = harness({ useast: ok });
    await first.handle(mcpCall(PAT));
    const key = [...first.entries.keys()][0];

    for (const failure of [rateLimited, () => new Response("unavailable", { status: 503 })]) {
      const { handle, seen, probed, entries } = harness({ useast: failure, insouth: ok }, { [key]: "useast" });
      const response = await handle(mcpCall(PAT));

      expect(response.status).toBe(failure().status);
      expect(seen.map((call) => call.region)).toEqual(["useast"]);
      expect(probed).toHaveLength(0);
      expect(entries.get(key)).toBe("useast");
    }
  });

  it("sends to the one region that cannot be probed when the others reject the token, and answers 502 when two cannot be probed", async () => {
    const network = () => {
      throw new TypeError("network");
    };
    const single = harness({ insouth: ok }, {}, { insouth: network });
    expect((await single.handle(mcpCall(PAT))).status).toBe(200);
    expect(single.seen.map((call) => call.region)).toEqual(["insouth"]);
    expect(single.entries.size).toBe(0);

    const { handle, seen, entries } = harness({}, {}, { insouth: network, useast: network });
    const response = await handle(mcpCall(PAT));

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "region_unavailable" });
    expect(seen).toEqual([]);
    expect(entries.size).toBe(0);
  });

  it("returns the first region's routing answer and CORS headers for a token no region knows", async () => {
    const corsHeaders = { "access-control-allow-origin": "https://app.example", allow: "POST" };
    const { handle, seen, probed } = harness({}, {}, {});
    const regional = harness({ insouth: () => Response.json({ code: "method_not_allowed" }, { status: 405, headers: corsHeaders }) }, {}, {
      insouth: () => Response.json({}, { status: 401, headers: { "www-authenticate": 'Bearer realm="memotron"' } })
    });
    const get = () => new Request("https://mcp.memotron.app/mcp", { headers: { authorization: `Bearer ${PAT}`, origin: "https://app.example" } });
    const response = await regional.handle(get());

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
    expect(response.headers.get("access-control-allow-origin")).toBe("https://app.example");
    expect(regional.seen.map((call) => [call.region, call.method])).toEqual([["insouth", "GET"]]);
    expect(regional.probed.every((call) => call.headers.get("origin") === "https://app.example")).toBe(true);
    expect((await handle(get())).status).toBe(401);
    expect(seen).toHaveLength(1);
    expect(probed).toHaveLength(3);
  });

  it("returns a probe's rate limit with its Retry-After and CORS headers, as the region gave them, when another region may also hold the token", async () => {
    const limited = () =>
      Response.json({ code: "rate_limited" }, { status: 429, headers: { "retry-after": "7", "access-control-allow-origin": "https://app.example" } });
    const { handle, seen, entries } = harness({}, {}, { useast: limited, euwest: () => Response.json({ code: "not_found" }, { status: 404 }) });
    const response = await handle(mcpCall(PAT, { headers: { origin: "https://app.example" } }));

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    expect(response.headers.get("access-control-allow-origin")).toBe("https://app.example");
    expect(seen).toEqual([]);
    expect(entries.size).toBe(0);
  });

  it("returns the routing answer of the only region whose probe failed, the request reaching no region that rejected the token", async () => {
    const notAllowed = () => Response.json({ code: "method_not_allowed" }, { status: 405, headers: { allow: "POST" } });
    const { handle, seen, entries } = harness({ useast: notAllowed }, {}, { insouth: rejectedProbe, useast: rateLimited });
    const response = await handle(new Request("https://mcp.memotron.app/mcp", { headers: { authorization: `Bearer ${PAT}` } }));

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
    expect(seen.map((call) => [call.region, call.method])).toEqual([["useast", "GET"]]);
    expect(entries.size).toBe(0);
  });

  it("takes a missing-scope 403 as proof of the token's region, but not a 403 without a Bearer challenge", async () => {
    const forbidden = () =>
      Response.json({}, { status: 403, headers: { "www-authenticate": 'Bearer realm="memotron", error="insufficient_scope"' } });
    const scope = harness({ insouth: forbidden });
    const denied = await scope.handle(mcpCall(PAT));
    expect(denied.status).toBe(403);
    expect(denied.headers.get("www-authenticate")).toContain(`resource_metadata="${METADATA_MCP}"`);
    expect(scope.seen.map((call) => call.region)).toEqual(["insouth"]);
    expect([...scope.entries.values()]).toEqual(["insouth"]);

    const originDenied = harness({ useast: ok }, {}, { useast: () => Response.json({ code: "forbidden" }, { status: 403 }) });
    expect((await originDenied.handle(mcpCall(PAT))).status).toBe(200);
    expect(originDenied.seen.map((call) => call.region)).toEqual(["useast"]);
    expect(originDenied.entries.size).toBe(0);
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

describe("interfaces edge: region lookup with a slow or stalled region", () => {
  const never = () => new Promise<Response>(() => undefined);
  const after = (ms: number, response: () => Response) =>
    new Promise<Response>((resolve) => setTimeout(() => resolve(response()), ms));
  const rejection = () => Response.json({ code: "unauthenticated" }, { status: 401, headers: { "www-authenticate": 'Bearer realm="memotron"' } });
  const status = (code: number, headers: Record<string, string> = {}) => () => Response.json({ status: code }, { status: code, headers });
  const apiWrite = () =>
    new Request("https://api.memotron.app/v1/memotron/nodes", {
      method: "POST",
      headers: { authorization: `Bearer ${PAT}`, "content-type": "application/json" },
      body: JSON.stringify({ label: "test" })
    });

  async function tokenKey(): Promise<string> {
    const first = harness({ insouth: ok });
    await first.handle(mcpCall(PAT));
    return [...first.entries.keys()][0];
  }

  /** Probes (to `/mcp/memotron`) answer with `probes[region]`, API requests with `requests[region]`; both default to a 401. */
  function stalledHarness(
    probes: Record<string, () => Promise<Response>>,
    requests: Record<string, () => Promise<Response>>,
    initialCache: Record<string, string> = {},
    cacheOverrides: Partial<RegionCache> = {}
  ) {
    const sent: string[] = [];
    const probed: string[] = [];
    const aborted: string[] = [];
    const kept: Promise<unknown>[] = [];
    const cacheWrites: string[] = [];
    const { cache, entries } = memoryCache(initialCache);
    const handle = createInterfacesEdge({
      config,
      regionCache: {
        ...cache,
        put: async (key, regionId) => (cacheWrites.push(`put ${regionId}`), cache.put(key, regionId)),
        delete: async (key) => (cacheWrites.push("delete"), cache.delete(key)),
        ...cacheOverrides
      },
      waitUntil: (work) => void kept.push(work),
      fetch: async ({ id }, request) => {
        const probe = new URL(request.url).pathname === "/mcp/memotron";
        (probe ? probed : sent).push(id);
        request.signal.addEventListener("abort", () => aborted.push(id));
        return ((probe ? probes : requests)[id] ?? (async () => rejection()))();
      }
    });
    return { handle, sent, probed, aborted, entries, kept, cacheWrites };
  }

  /**
   * Moves fake time in 100 ms steps, but only while the edge or a region has a
   * timer armed, after a real event-loop turn, so a slow token digest or body
   * read never counts. Returns the fake time that passed.
   */
  async function advanceUntil(done: () => boolean): Promise<number> {
    const started = Date.now();
    for (let turn = 0; turn < 20_000 && !done(); turn++) {
      await new Promise((resolve) => setImmediate(resolve));
      if (!done() && vi.getTimerCount() > 0) await vi.advanceTimersByTimeAsync(100);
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

  async function withStepTimers(run: () => Promise<void>): Promise<void> {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      await run();
    } finally {
      vi.useRealTimers();
    }
  }

  it("never sends to a region whose probe answers late, where a pre-auth 404 waits; the home's 201 is returned and the request runs once", async () => {
    const key = await tokenKey();
    await withStepTimers(async () => {
      let lateBodyCancelled = false;
      const lateRejection = () =>
        new Response(new ReadableStream({ cancel: () => void (lateBodyCancelled = true) }), {
          status: 401,
          headers: { "www-authenticate": 'Bearer realm="memotron"' }
        });
      const { handle, sent, probed, entries } = stalledHarness(
        { insouth: () => after(1_000, lateRejection), useast: () => after(500, pong) },
        { insouth: async () => status(404)(), useast: () => after(3_000, status(201)) }
      );
      const { response, elapsed } = await settle(handle(apiWrite()));
      expect(response.status).toBe(201);
      expect(elapsed).toBeLessThan(LOOKUP_PROBE_DEADLINE_MS);
      expect(probed).toEqual(["insouth", "useast", "euwest"]);
      expect(sent).toEqual(["useast"]);
      expect(entries.get(key)).toBe("useast");
      expect(lateBodyCancelled).toBe(true);
    });
  });

  it("returns a slow cached region's late 503 when no other region proves the token, sending the request nowhere else", async () => {
    const key = await tokenKey();
    await withStepTimers(async () => {
      const { handle, sent, probed, entries, cacheWrites } = stalledHarness(
        {},
        { insouth: () => after(7_000, status(503)), useast: async () => status(201)() },
        { [key]: "insouth" }
      );
      const { response } = await settle(handle(apiWrite()));
      expect(response.status).toBe(503);
      expect(sent).toEqual(["insouth"]);
      expect(probed).toEqual(["useast", "euwest"]);
      expect(entries.get(key)).toBe("insouth");
      expect(cacheWrites).toEqual([]);
    });
  });

  it("recovers from a stale cached region that stalls: the region that proves the token gets the request and the cache entry", async () => {
    const key = await tokenKey();
    await withStepTimers(async () => {
      const { handle, sent, probed, entries, cacheWrites } = stalledHarness(
        { useast: async () => pong() },
        { insouth: never, useast: async () => status(201)() },
        { [key]: "insouth" }
      );
      const { response, elapsed } = await settle(handle(apiWrite()));
      expect(response.status).toBe(201);
      expect(elapsed).toBeLessThanOrEqual(LOOKUP_PROBE_DEADLINE_MS + 200);
      expect(sent).toEqual(["insouth", "useast"]);
      expect(probed).toEqual(["useast", "euwest"]);
      expect(cacheWrites).toEqual(["put useast"]);
      expect(entries.get(key)).toBe("useast");
    });
  });

  it.each([
    ["404", status(404)],
    ["409 with Retry-After", status(409, { "retry-after": "2" })]
  ])("returns the home's %s at once when an earlier region's probe stalls, sending the request once", async (_name, homeAnswer) => {
    const key = await tokenKey();
    await withStepTimers(async () => {
      const { handle, sent, aborted, entries, kept } = stalledHarness(
        { insouth: never, useast: async () => pong() },
        { useast: async () => homeAnswer() }
      );
      const { response, elapsed } = await settle(handle(apiWrite()));
      const expected = homeAnswer();
      expect(response.status).toBe(expected.status);
      expect(response.headers.get("retry-after")).toBe(expected.headers.get("retry-after"));
      expect(elapsed).toBeLessThan(LOOKUP_PROBE_DEADLINE_MS);
      expect(sent).toEqual(["useast"]);
      expect(entries.get(key)).toBe("useast");
      await advanceUntil(() => aborted.length > 0);
      expect(aborted).toEqual(["insouth"]);
      await Promise.all(kept);
    });
  });

  it("sends the request once to a home whose ping outlasts the probe deadline when every other region rejects the token", async () => {
    await withStepTimers(async () => {
      const { handle, sent, aborted, cacheWrites, kept } = stalledHarness({ useast: never }, { useast: async () => status(201)() });
      const { response, elapsed } = await settle(handle(apiWrite()));
      await Promise.all(kept);
      expect(response.status).toBe(201);
      expect(elapsed).toBeGreaterThanOrEqual(LOOKUP_PROBE_DEADLINE_MS);
      expect(elapsed).toBeLessThanOrEqual(LOOKUP_PROBE_DEADLINE_MS + 200);
      expect(sent).toEqual(["useast"]);
      expect(aborted).toEqual(["useast"]);
      expect(cacheWrites).toEqual([]);
    });
  });

  it("answers 504 after the probe deadline when two regions may hold the token, sending the request nowhere", async () => {
    await withStepTimers(async () => {
      const { handle, sent, aborted, entries } = stalledHarness({ useast: never, euwest: never }, {});
      const { response, elapsed } = await settle(handle(apiWrite()));
      expect(response.status).toBe(504);
      expect(await response.json()).toMatchObject({ code: "region_timeout" });
      expect(elapsed).toBeGreaterThanOrEqual(LOOKUP_PROBE_DEADLINE_MS);
      expect(elapsed).toBeLessThanOrEqual(LOOKUP_PROBE_DEADLINE_MS + 200);
      expect(sent).toEqual([]);
      expect(aborted).toEqual(["useast", "euwest"]);
      expect(entries.size).toBe(0);
    });
  });

  it("answers 504 after the answer deadline when the region it sent the request to stalls, never aborting or resending it", async () => {
    const key = await tokenKey();
    await withStepTimers(async () => {
      for (const initialCache of [{ [key]: "insouth" }, {}]) {
        const { handle, sent, aborted, kept } = stalledHarness({ insouth: async () => pong() }, { insouth: never }, initialCache);
        const { response, elapsed } = await settle(handle(apiWrite()));
        expect(response.status).toBe(504);
        expect(await response.json()).toMatchObject({ code: "region_timeout" });
        expect(elapsed).toBeGreaterThanOrEqual(REGION_ANSWER_DEADLINE_MS);
        expect(elapsed).toBeLessThanOrEqual(REGION_ANSWER_DEADLINE_MS + 200);
        expect(sent).toEqual(["insouth"]);
        expect(aborted).not.toContain("insouth");
        expect(kept.length).toBeGreaterThan(0);
      }
    });
  });

  describe("only a positive probe proof picks or caches a region", () => {
    const inconclusive = [400, 404, 405, 406, 415].map((code) => [code] as const);
    const PONG_TEXT = JSON.stringify({ jsonrpc: "2.0", id: "interfaces-edge-probe", result: {} });
    const missingScope = () =>
      Response.json({ code: "insufficient_scope" }, { status: 403, headers: { "www-authenticate": 'Bearer realm="memotron", error="insufficient_scope"' } });

    it.each(inconclusive)("cold: an earlier region's probe %i is inconclusive; the home's pong gets the request once and the cache", async (code) => {
      const key = await tokenKey();
      await withStepTimers(async () => {
        const { handle, sent, entries, cacheWrites, kept } = stalledHarness(
          { insouth: async () => status(code)(), useast: () => after(500, pong) },
          { insouth: async () => status(code)(), useast: async () => status(201)() }
        );
        const { response } = await settle(handle(apiWrite()));
        await Promise.all(kept);
        expect(response.status).toBe(201);
        expect(sent).toEqual(["useast"]);
        expect(cacheWrites).toEqual(["put useast"]);
        expect(entries.get(key)).toBe("useast");
      });
    });

    it.each(inconclusive)("cached home slower than the probe deadline: another region's probe %i never takes the request from it", async (code) => {
      const key = await tokenKey();
      await withStepTimers(async () => {
        const { handle, sent, probed, aborted, entries, cacheWrites, kept } = stalledHarness(
          { insouth: async () => status(code)() },
          { useast: () => after(6_000, status(201)), insouth: async () => status(code)() },
          { [key]: "useast" }
        );
        const { response } = await settle(handle(apiWrite()));
        await Promise.all(kept);
        expect(response.status).toBe(201);
        expect(sent).toEqual(["useast"]);
        expect(probed).toEqual(["insouth", "euwest"]);
        expect(aborted).toEqual([]);
        expect(cacheWrites).toEqual([]);
        expect(entries.get(key)).toBe("useast");
      });
    });

    it("without a proof, sends the request once to the only inconclusive region and returns its answer as is, caching nothing", async () => {
      const lives = stalledHarness({ insouth: async () => status(404)() }, { insouth: async () => status(201)() });
      expect((await lives.handle(apiWrite())).status).toBe(201);
      await Promise.all(lives.kept);
      expect(lives.sent).toEqual(["insouth"]);
      expect(lives.cacheWrites).toEqual([]);

      const unknown = stalledHarness({ insouth: async () => status(404)() }, {});
      expect((await unknown.handle(apiWrite())).status).toBe(401);
      await Promise.all(unknown.kept);
      expect(unknown.sent).toEqual(["insouth"]);
      expect(unknown.cacheWrites).toEqual([]);
    });

    it("without a proof, returns a home's failed probe with its Retry-After when another region is inconclusive, sending the request nowhere", async () => {
      const { handle, sent, probed, cacheWrites, kept } = stalledHarness(
        { insouth: async () => status(404)(), useast: async () => status(503, { "retry-after": "7" })() },
        { insouth: async () => status(404)(), useast: async () => status(201)() }
      );
      const response = await handle(apiWrite());
      await Promise.all(kept);
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("7");
      expect(sent).toEqual([]);
      expect(probed).toEqual(["insouth", "useast", "euwest"]);
      expect(cacheWrites).toEqual([]);
    });

    it("without a proof, answers 503 region_unknown with Retry-After when two regions are inconclusive, sending the request nowhere", async () => {
      const { handle, sent, cacheWrites, kept } = stalledHarness(
        { insouth: async () => status(404)(), useast: async () => status(404)() },
        { insouth: async () => status(404)(), useast: async () => status(201)() }
      );
      const response = await handle(apiWrite());
      await Promise.all(kept);
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("5");
      expect(await response.json()).toMatchObject({ code: "region_unknown" });
      expect(sent).toEqual([]);
      expect(cacheWrites).toEqual([]);
    });

    it("without a proof, asks inconclusive regions before a rejecting region whose routing answer could hide the home", async () => {
      const { handle, sent, cacheWrites, kept } = stalledHarness(
        { useast: async () => status(415)() },
        { insouth: async () => status(404)(), useast: async () => status(201)() }
      );
      const response = await handle(apiWrite());
      await Promise.all(kept);
      expect(response.status).toBe(201);
      expect(sent).toEqual(["useast"]);
      expect(cacheWrites).toEqual([]);
    });

    it("gives a probe one deadline through its body: a 2xx whose body stalls is a failure, its stream cancelled, and the only candidate gets the request once", async () => {
      await withStepTimers(async () => {
        let streamCancelled = false;
        const stalledBody = () =>
          new Response(new ReadableStream({ cancel: () => void (streamCancelled = true) }), { headers: { "content-type": "application/json" } });
        const { handle, sent, cacheWrites, kept } = stalledHarness(
          { insouth: () => after(3_000, stalledBody) },
          { insouth: async () => status(201)() }
        );
        const { response, elapsed } = await settle(handle(apiWrite()));
        await Promise.all(kept);
        expect(response.status).toBe(201);
        expect(elapsed).toBeGreaterThanOrEqual(LOOKUP_PROBE_DEADLINE_MS);
        expect(elapsed).toBeLessThanOrEqual(LOOKUP_PROBE_DEADLINE_MS + 200);
        expect(sent).toEqual(["insouth"]);
        expect(cacheWrites).toEqual([]);
        expect(streamCancelled).toBe(true);
      });
    });

    it("takes no proof from a JSON body whose first chunk looks like a pong or an SSE event until the next chunk spoils it", async () => {
      const result = JSON.stringify({ jsonrpc: "2.0", id: "interfaces-edge-probe", result: {} });
      for (const [first, rest] of [[`data: ${result}`, "x\n\n"], [result, " trailing"]]) {
        const spoiled = () =>
          new Response(
            new ReadableStream({
              start: (controller) => {
                controller.enqueue(new TextEncoder().encode(first));
                setImmediate(() => (controller.enqueue(new TextEncoder().encode(rest)), controller.close()));
              }
            }),
            { headers: { "content-type": "application/json" } }
          );
        const key = await tokenKey();
        const { handle, sent, entries, kept } = stalledHarness(
          { insouth: async () => spoiled(), useast: () => after(20, pong) },
          { useast: async () => status(201)() }
        );
        expect((await handle(apiWrite())).status).toBe(201);
        await Promise.all(kept);
        expect(sent).toEqual(["useast"]);
        expect(entries.get(key)).toBe("useast");
      }
    });

    it.each([
      ["a 403 whose realm only mentions insufficient_scope", () =>
        Response.json({}, { status: 403, headers: { "www-authenticate": 'Bearer realm="memotron error=insufficient_scope"' } })],
      ["a 403 whose error value runs into other text", () =>
        Response.json({}, { status: 403, headers: { "www-authenticate": 'Bearer error="insufficient_scope"junk' } })],
      ["a 403 whose Bearer scheme runs into a comma", () =>
        Response.json({}, { status: 403, headers: { "www-authenticate": 'Bearer,error="insufficient_scope"' } })],
      ["a JSON-RPC answer holding both a result and an error", () =>
        Response.json({ jsonrpc: "2.0", id: "interfaces-edge-probe", result: {}, error: { code: -32603, message: "failed" } })],
      ["a JSON-RPC answer whose result is an array", () => Response.json({ jsonrpc: "2.0", id: "interfaces-edge-probe", result: [] })],
      ["an SSE pong whose event never ends", () =>
        new Response(`data: ${JSON.stringify({ jsonrpc: "2.0", id: "interfaces-edge-probe", result: {} })}`, { headers: { "content-type": "text/event-stream" } })],
      ["an SSE pong past the size limit", () =>
        new Response(`: ${"x".repeat(70_000)}\n\ndata: ${PONG_TEXT}\n\n`, {
          headers: { "content-type": "text/event-stream" }
        })],
      ["a complete SSE pong", () => new Response(`event: message\ndata: ${PONG_TEXT}\n\n`, { headers: { "content-type": "text/event-stream" } })],
      ["an SSE pong ended by bare CR line endings", () => new Response(`data: ${PONG_TEXT}\r\r`, { headers: { "content-type": "text/event-stream" } })],
      ["an application/json body framed as an SSE event", () => new Response(`data: ${PONG_TEXT}\n\n`, { headers: { "content-type": "application/json" } })],
      ["a pong labelled text/plain", () => new Response(PONG_TEXT, { headers: { "content-type": "text/plain" } })],
      ["a JSON pong of more than 64 KiB in fewer than 64 Ki characters", () =>
        Response.json({ jsonrpc: "2.0", id: "interfaces-edge-probe", result: { pad: "\u00e9".repeat(40_000) } })],
      ["a 403 that repeats its error", () =>
        Response.json({}, { status: 403, headers: { "www-authenticate": 'Bearer error="insufficient_scope", error="insufficient_scope"' } })],
      ["a 403 whose errors conflict", () =>
        Response.json({}, { status: 403, headers: { "www-authenticate": 'Bearer error="insufficient_scope", error="invalid_token"' } })],
      ["a 403 holding a second challenge", () =>
        Response.json({}, { status: 403, headers: { "www-authenticate": 'Bearer error="insufficient_scope", Basic realm="memotron"' } })],
      ["a 403 whose quoted value never closes", () =>
        Response.json({}, { status: 403, headers: { "www-authenticate": 'Bearer error="insufficient_scope' } })]
    ])("takes no proof from %s: as the only candidate the region gets the request once, and nothing is cached", async (_name, malformed) => {
      const { handle, sent, cacheWrites, kept } = stalledHarness({ insouth: async () => malformed() }, { insouth: async () => status(201)() });
      expect((await handle(apiWrite())).status).toBe(201);
      await Promise.all(kept);
      expect(sent).toEqual(["insouth"]);
      expect(cacheWrites).toEqual([]);
    });

    it("reads a JSON probe body up to exactly 64 KiB by byte count, in any chunks, and parses it once at its end", async () => {
      const bare = JSON.stringify({ jsonrpc: "2.0", id: "interfaces-edge-probe", result: { pad: "" } });
      const exact = bare.replace('"pad":""', `"pad":"${"x".repeat(64 * 1024 - bare.length)}"`);
      expect(new TextEncoder().encode(exact).byteLength).toBe(64 * 1024);
      const chunked = (text: string, size: number) => () => {
        const bytes = new TextEncoder().encode(text);
        return new Response(
          new ReadableStream({
            start: (controller) => {
              for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
              controller.close();
            }
          }),
          { headers: { "content-type": "application/json; charset=utf-8" } }
        );
      };
      for (const [proof, cached] of [[chunked(exact, 64 * 1024), true], [chunked(exact, 97), true], [chunked(`${exact} `, 64 * 1024 + 1), false]] as const) {
        const parse = vi.spyOn(JSON, "parse");
        try {
          const key = await tokenKey();
          parse.mockClear();
          const { handle, sent, entries, kept } = stalledHarness({ insouth: async () => proof() }, { insouth: async () => status(201)() });
          expect((await handle(apiWrite())).status).toBe(201);
          await Promise.all(kept);
          expect(sent).toEqual(["insouth"]);
          expect(entries.has(key)).toBe(cached);
          expect(parse.mock.calls.filter(([text]) => String(text).includes("interfaces-edge-probe")).length).toBe(cached ? 1 : 0);
        } finally {
          parse.mockRestore();
        }
      }
    });

    it("takes a 2xx probe answer without the ping result as inconclusive", async () => {
      for (const answer of [ok, () => Response.json({ jsonrpc: "2.0", id: "another-id", result: {} }), () => new Response("not json")]) {
        const { handle, sent, cacheWrites, kept } = stalledHarness({ insouth: async () => answer() }, {});
        expect((await handle(apiWrite())).status).toBe(401);
        await Promise.all(kept);
        expect(sent).toEqual(["insouth"]);
        expect(cacheWrites).toEqual([]);
      }
    });

    it.each([
      ["a JSON pong", pong],
      ["a missing-scope 403", missingScope]
    ])("routes to and caches the region whose probe gives %s, behind an earlier inconclusive 404", async (_name, proof) => {
      const key = await tokenKey();
      const { handle, sent, entries, cacheWrites, kept } = stalledHarness(
        { insouth: async () => status(404)(), useast: async () => proof() },
        { insouth: async () => status(404)(), useast: async () => status(201)() }
      );
      expect((await handle(apiWrite())).status).toBe(201);
      await Promise.all(kept);
      expect(sent).toEqual(["useast"]);
      expect(cacheWrites).toEqual(["put useast"]);
      expect(entries.get(key)).toBe("useast");
    });
  });

  it("makes one cache write per lookup: a put for the new region after the cached one rejects, else only a delete", async () => {
    const key = await tokenKey();
    const moved = stalledHarness(
      { useast: async () => pong() },
      { useast: async () => status(201)() },
      { [key]: "insouth" }
    );
    expect((await moved.handle(apiWrite())).status).toBe(201);
    expect(moved.sent).toEqual(["insouth", "useast"]);
    expect(moved.probed).toEqual(["useast", "euwest"]);
    await Promise.all(moved.kept);
    expect(moved.cacheWrites).toEqual(["put useast"]);
    expect(moved.entries.get(key)).toBe("useast");

    const revoked = stalledHarness({}, {}, { [key]: "insouth" });
    expect((await revoked.handle(apiWrite())).status).toBe(401);
    expect(revoked.sent).toEqual(["insouth"]);
    await Promise.all(revoked.kept);
    expect(revoked.cacheWrites).toEqual(["delete"]);
    expect(revoked.entries.size).toBe(0);
  });

  it("does not let a stalled region cache hold the lookup back, and keeps pending work alive after answering", async () => {
    await withStepTimers(async () => {
      const stalledCache = { get: () => new Promise<string | null>(() => undefined), put: () => new Promise<void>(() => undefined) };
      const { handle, sent, kept } = stalledHarness(
        { insouth: never, useast: async () => pong() },
        { useast: async () => ok() },
        {},
        stalledCache
      );
      const { response, elapsed } = await settle(handle(apiWrite()));
      expect(response.status).toBe(200);
      expect(elapsed).toBeLessThanOrEqual(REGION_CACHE_READ_DEADLINE_MS + 200);
      expect(sent).toEqual(["useast"]);
      expect(kept.length).toBeGreaterThanOrEqual(4);
    });
  });
});
