import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { cacheApiRegionCache } from "../../../services/interfaces-edge/src/worker";

const config = JSON.stringify({
  apps: [
    {
      app: "pointron",
      mcpHost: "mcp.pointron.app",
      apiHost: "api.pointron.app",
      regions: [{ id: "insouth", authority: "https://account-insouth.pointron.app", binding: "ACCOUNT_INSOUTH" }]
    }
  ]
});

/** A Cache API stand-in keyed by URL. */
function fakeCache() {
  const entries = new Map<string, Response>();
  return {
    entries,
    match: async (url: string) => entries.get(url)?.clone(),
    put: async (url: string, response: Response) => void entries.set(url, response),
    delete: async (url: string) => entries.delete(url)
  } as unknown as Cache & { entries: Map<string, Response> };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("interfaces edge worker", () => {
  it("answers 503 without forwarding when its config is missing or invalid", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (const raw of [undefined, "{", JSON.stringify({ apps: [] })]) {
      const response = await worker.fetch(new Request("https://mcp.pointron.app/mcp", { method: "POST" }), {
        INTERFACES_EDGE_CONFIG: raw
      });
      expect(response.status).toBe(503);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("forwards through the region's service binding, never the global fetch", async () => {
    vi.stubGlobal("caches", { default: fakeCache() });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const binding = { fetch: vi.fn(async (_request: Request) => Response.json({ ok: true })) };
    const response = await worker.fetch(
      new Request("https://mcp.pointron.app/mcp?trace=1", {
        method: "POST",
        headers: { authorization: "Bearer test-personal-access-token", "cf-connecting-ip": "192.0.2.1" },
        body: "{}"
      }),
      { INTERFACES_EDGE_CONFIG: config, ACCOUNT_INSOUTH: binding as unknown as Fetcher }
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(binding.fetch).toHaveBeenCalledTimes(2);
    const [probe] = binding.fetch.mock.calls[0];
    expect(probe.url).toBe("https://account-insouth.pointron.app/mcp/pointron");
    expect(probe.headers.get("authorization")).toBe("Bearer test-personal-access-token");
    const [forwarded] = binding.fetch.mock.calls[1];
    expect(forwarded.url).toBe("https://account-insouth.pointron.app/mcp/pointron?trace=1");
    expect(forwarded.method).toBe("POST");
    expect(forwarded.headers.get("authorization")).toBe("Bearer test-personal-access-token");
    expect(forwarded.headers.get("cf-connecting-ip")).toBe("192.0.2.1");
    expect(await forwarded.text()).toBe("{}");
  });

  it("answers 503 without forwarding when a configured service binding is missing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (const ACCOUNT_INSOUTH of [undefined, "not-a-binding"]) {
      const response = await worker.fetch(new Request("https://mcp.pointron.app/mcp", { method: "POST" }), {
        INTERFACES_EDGE_CONFIG: config,
        ACCOUNT_INSOUTH
      });
      expect(response.status).toBe(503);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("serves metadata from its config", async () => {
    vi.stubGlobal("caches", { default: fakeCache() });
    const response = await worker.fetch(new Request("https://mcp.pointron.app/.well-known/oauth-protected-resource"), {
      INTERFACES_EDGE_CONFIG: config,
      ACCOUNT_INSOUTH: { fetch: vi.fn() } as unknown as Fetcher
    });
    expect(await response.json()).toMatchObject({ resource: "https://mcp.pointron.app/mcp" });
  });

  it("keeps only the region id, under the stable origin, for the cache's lifetime", async () => {
    const cache = fakeCache();
    const regions = cacheApiRegionCache(cache, "https://api.pointron.app");
    await regions.put("abc", "useast");

    const [[url, stored]] = [...cache.entries];
    expect(url).toBe("https://api.pointron.app/__interfaces-edge/region/abc");
    expect(stored.headers.get("cache-control")).toBe("max-age=3600");
    expect(await regions.get("abc")).toBe("useast");
    await regions.delete("abc");
    expect(await regions.get("abc")).toBeNull();
  });
});
