import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { routeDefinitions } from "../../../services/account/scripts/wrangler-config.mjs";
import { edgeApps, renderEdgeConfig } from "../../../services/interfaces-edge/scripts/edge-config.mjs";
import { parseEdgeConfig } from "../../../services/interfaces-edge/src/config";

const servicesRoot = path.resolve(__dirname, "../../../services");
const accountConfig = JSON.parse(fs.readFileSync(path.join(servicesRoot, "account/config/environments.json"), "utf8"));
const edgeConfig = JSON.parse(fs.readFileSync(path.join(servicesRoot, "interfaces-edge/config/edge.json"), "utf8"));

/** The `INTERFACES_EDGE_CONFIG` value of an environment's rendered Wrangler config. */
function renderedEdgeConfig(environment: string): string {
  const toml = renderEdgeConfig(accountConfig, edgeConfig, environment);
  return JSON.parse(/^INTERFACES_EDGE_CONFIG = (.*)$/m.exec(toml)![1]);
}

/** The service bindings (binding to script name) of an environment's rendered Wrangler config. */
function renderedServices(environment: string): Map<string, string> {
  const toml = renderEdgeConfig(accountConfig, edgeConfig, environment);
  const pairs = [...toml.matchAll(/\[\[services\]\]\nbinding = "([^"]+)"\nservice = "([^"]+)"/g)];
  return new Map(pairs.map((match) => [match[1], match[2]]));
}

function routePatterns(toml: string): string[] {
  return [...toml.matchAll(/\[\[routes\]\]\npattern = "([^"]+)"/g)].map((match) => match[1]);
}

/** Cloudflare route matching for the patterns rendered here: an exact host, then an exact path or a `/*` prefix. */
function routeMatches(pattern: string, url: string): boolean {
  const { host, pathname } = new URL(url);
  const slash = pattern.indexOf("/");
  if (pattern.slice(0, slash) !== host) return false;
  const path = pattern.slice(slash);
  return path.endsWith("*") ? pathname.startsWith(path.slice(0, -1)) : pathname === path;
}

describe("interfaces edge config generation", () => {
  it("gives each app stable live hosts that forward to the app's regional account hosts", () => {
    const apps = edgeApps(accountConfig, edgeConfig, "live");
    expect(apps.map((entry: { app: string }) => entry.app).sort()).toEqual(["memotron", "nucleum", "pointron"]);
    const memotron = apps.find((entry: { app: string }) => entry.app === "memotron");
    expect(memotron).toMatchObject({ mcpHost: "mcp.memotron.app", apiHost: "api.memotron.app" });
    expect(memotron.regions.map((region: { id: string }) => region.id)).toEqual(Object.keys(accountConfig.regions));
  });

  it("forwards each app only to that app's routed account hosts, through a binding to the Worker routed there", () => {
    for (const environment of ["dev", "pre", "live"]) {
      const routeByHost = new Map(
        routeDefinitions(accountConfig, environment).map((route: { pattern: string; productDomain: string; script: string }) => [
          route.pattern.replace(/\/\*$/, ""),
          route
        ])
      );
      const services = renderedServices(environment);
      for (const entry of edgeApps(accountConfig, edgeConfig, environment)) {
        for (const region of entry.regions) {
          const route = routeByHost.get(new URL(region.authority).hostname);
          expect(route?.productDomain, `${environment} ${region.authority}`).toBe(accountConfig.productDomains[entry.app]);
          expect(services.get(region.binding), `${environment} ${region.binding}`).toBe(route?.script);
        }
      }
    }
  });

  it("renders a config the Worker accepts, adding routes only when asked", () => {
    for (const environment of ["dev", "pre", "live"]) {
      const resolved = parseEdgeConfig(renderedEdgeConfig(environment));
      expect(resolved.sites.size).toBe(6);
      expect([...resolved.bindings].sort()).toEqual([...renderedServices(environment).keys()].sort());
    }
    expect(renderEdgeConfig(accountConfig, edgeConfig, "dev")).not.toContain("[[routes]]");
    const routed = renderEdgeConfig(accountConfig, edgeConfig, "dev", { includeRoutes: true });
    expect(routed).toContain('pattern = "memotron-mcp.21n.dev/*"\nzone_name = "21n.dev"');
  });

  it("routes every stable MCP path but only the versioned API and its metadata on the API hosts", () => {
    const patterns = routePatterns(renderEdgeConfig(accountConfig, edgeConfig, "live", { includeRoutes: true }));
    const routed = (url: string) => patterns.some((pattern) => routeMatches(pattern, url));
    for (const url of [
      "https://mcp.memotron.app/mcp",
      "https://mcp.memotron.app/mcp/memotron",
      "https://mcp.memotron.app/.well-known/oauth-protected-resource/mcp/memotron",
      "https://api.memotron.app/v1/memotron",
      "https://api.memotron.app/v1/memotron/nodes?limit=5",
      "https://api.memotron.app/.well-known/oauth-protected-resource",
      "https://api.memotron.app/.well-known/oauth-protected-resource/v1/memotron",
      "https://api.pointron.app/v1/pointron/nodes"
    ]) {
      expect(routed(url), url).toBe(true);
    }
    for (const url of [
      "https://api.memotron.app/account/n/action",
      "https://api.memotron.app/oauth/google",
      "https://api.pointron.app/oauth/apple",
      "https://api.pointron.app/",
      "https://api.memotron.app/v1/pointron/nodes",
      "https://api.memotron.app/v1"
    ]) {
      expect(routed(url), url).toBe(false);
    }
  });

  it("routes the metadata of every path under the app's API root, and of no other app", () => {
    const patterns = routePatterns(renderEdgeConfig(accountConfig, edgeConfig, "live", { includeRoutes: true }));
    const routed = (url: string) => patterns.some((pattern) => routeMatches(pattern, url));
    expect(routed("https://api.memotron.app/.well-known/oauth-protected-resource/v1/memotron/nodes")).toBe(true);
    expect(routed("https://api.pointron.app/.well-known/oauth-protected-resource/v1/pointron/nodes/test-node-id")).toBe(true);
    expect(routed("https://api.memotron.app/.well-known/oauth-protected-resource/v1/pointron/nodes")).toBe(false);
  });

  it("refuses an environment without stable hosts", () => {
    expect(() => edgeApps(accountConfig, edgeConfig, "local")).toThrow(/Unknown interfaces edge environment/);
  });
});

describe("interfaces edge config validation", () => {
  const app = (overrides: Record<string, unknown> = {}, regionOverrides: Record<string, unknown> = {}) => ({
    app: "memotron",
    mcpHost: "mcp.memotron.app",
    apiHost: "api.memotron.app",
    regions: [{ id: "insouth", authority: "https://account-insouth.memotron.app", binding: "ACCOUNT_INSOUTH", ...regionOverrides }],
    ...overrides
  });
  const parse = (apps: unknown[]) => () => parseEdgeConfig(JSON.stringify({ apps }));

  it("accepts https authorities and http only on loopback", () => {
    expect(parse([app()])).not.toThrow();
    expect(parse([app({}, { authority: "http://127.0.0.1:8787" })])).not.toThrow();
  });

  it("fails closed on a missing, empty or unsafe config", () => {
    expect(() => parseEdgeConfig(undefined)).toThrow();
    expect(parse([])).toThrow();
    expect(parse([app({}, { authority: "http://account-insouth.memotron.app" })])).toThrow();
    expect(parse([app({}, { authority: "https://account-insouth.memotron.app/v1" })])).toThrow();
    expect(parse([app({ regions: [] })])).toThrow();
    expect(parse([app({ apiHost: "mcp.memotron.app" })])).toThrow(/configured twice/);
    expect(parse([app({ mcpHost: "https://mcp.memotron.app" })])).toThrow();
    expect(
      parse([app(), app({ app: "pointron", mcpHost: "mcp.pointron.app", apiHost: "api.pointron.app" }, { id: "useast" })])
    ).toThrow(/regions insouth and useast/);
  });

  it("rejects missing or malformed identifiers and service bindings", () => {
    expect(parse([app({ app: undefined })])).toThrow(/Invalid app id/);
    expect(parse([app({}, { id: undefined })])).toThrow(/invalid or repeated region id/);
    expect(parse([app({ mcpHost: undefined })])).toThrow(/invalid mcp host/);
    expect(parse([app({}, { binding: undefined })])).toThrow(/invalid service binding/);
    expect(parse([app({}, { binding: "account-insouth" })])).toThrow(/invalid service binding/);
    expect(
      parse([
        app({
          regions: [
            { id: "insouth", authority: "https://account-insouth.memotron.app", binding: "ACCOUNT" },
            { id: "useast", authority: "https://account-useast.memotron.app", binding: "ACCOUNT" }
          ]
        })
      ])
    ).toThrow(/ACCOUNT is configured for regions insouth and useast/);
  });
});
