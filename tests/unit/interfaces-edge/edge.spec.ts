import { describe, expect, it } from "vitest";
import { parseEdgeConfig } from "../../../services/interfaces-edge/src/config";
import { createInterfacesEdge, MAX_FORWARDED_BODY_BYTES } from "../../../services/interfaces-edge/src/edge";
import type { RegionCache } from "../../../services/interfaces-edge/src/region";

const regions = ["insouth", "useast", "euwest"];
const config = parseEdgeConfig(
  JSON.stringify({
    apps: ["memotron", "nucleum"].map((app) => ({
      app,
      mcpHost: `mcp.${app}.app`,
      apiHost: `api.${app}.app`,
      regions: regions.map((id) => ({ id, authority: `https://account-${id}.${app}.app` }))
    }))
  })
);

const PAT = "test-personal-access-token";
const METADATA_MCP = "https://mcp.memotron.app/.well-known/oauth-protected-resource/mcp";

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
    fetch: async (request) => {
      const region = /account-([a-z]+)\./.exec(new URL(request.url).hostname)![1];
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
const mcpCall = (token: string | null, init: RequestInit = {}) =>
  new Request("https://mcp.memotron.app/mcp", {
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
  it("serves MCP protected resource metadata naming the stable URL without a token or a region", async () => {
    const { handle, seen } = harness();
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const response = await handle(new Request(`https://mcp.memotron.app${path}`));
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(await response.json()).toEqual({
        resource: "https://mcp.memotron.app/mcp",
        bearer_methods_supported: ["header"],
        scopes_supported: ["memotron:read", "memotron:write", "nucleum:read", "nucleum:write"],
        resource_name: "Memotron MCP server"
      });
    }
    expect(seen).toHaveLength(0);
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

  it("challenges a request without a Bearer token at the edge, pointing at the metadata", async () => {
    const { handle, seen } = harness({ insouth: ok });
    for (const authorization of [undefined, `Basic ${PAT}`]) {
      const response = await handle(mcpCall(null, { headers: authorization ? { authorization } : {} }));
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe(`Bearer realm="memotron", resource_metadata="${METADATA_MCP}"`);
    }
    expect(seen).toHaveLength(0);
  });

  it("passes a CORS preflight to the first region", async () => {
    const { handle, seen } = harness({ insouth: () => new Response(null, { status: 204 }) });
    const response = await handle(new Request("https://api.memotron.app/v1/memotron/nodes", { method: "OPTIONS" }));

    expect(response.status).toBe(204);
    expect(seen.map((call) => [call.region, call.method])).toEqual([["insouth", "OPTIONS"]]);
  });

  it("serves nothing outside the host's app paths", async () => {
    const { handle, seen } = harness({ insouth: ok });
    const auth = { authorization: `Bearer ${PAT}` };
    const paths = [
      "https://mcp.memotron.app/mcp/nucleum",
      "https://mcp.memotron.app/v1/memotron/nodes",
      "https://api.memotron.app/v1/nucleum/nodes",
      "https://api.memotron.app/v1/memotronx",
      "https://api.memotron.app/.well-known/oauth-protected-resource/mcp",
      "https://account-insouth.memotron.app/v1/memotron/nodes"
    ];
    for (const url of paths) {
      expect((await handle(new Request(url, { headers: auth }))).status, url).toBe(404);
    }
    expect(seen).toHaveLength(0);
  });
});
