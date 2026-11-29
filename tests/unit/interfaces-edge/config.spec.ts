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

describe("interfaces edge config generation", () => {
  it("gives each app stable live hosts that forward to the app's regional account hosts", () => {
    const apps = edgeApps(accountConfig, edgeConfig, "live");
    expect(apps.map((entry: { app: string }) => entry.app).sort()).toEqual(["memotron", "nucleum", "pointron"]);
    const memotron = apps.find((entry: { app: string }) => entry.app === "memotron");
    expect(memotron).toMatchObject({ mcpHost: "mcp.memotron.app", apiHost: "api.memotron.app" });
    expect(memotron.regions.map((region: { id: string }) => region.id)).toEqual(Object.keys(accountConfig.regions));
  });

  it("forwards each app only to that app's routed account hosts, in every environment", () => {
    for (const environment of ["dev", "pre", "live"]) {
      const domainByHost = new Map(
        routeDefinitions(accountConfig, environment).map((route: { pattern: string; productDomain: string }) => [
          route.pattern.replace(/\/\*$/, ""),
          route.productDomain
        ])
      );
      for (const entry of edgeApps(accountConfig, edgeConfig, environment)) {
        for (const region of entry.regions) {
          const host = new URL(region.authority).hostname;
          expect(domainByHost.get(host), `${environment} ${host}`).toBe(accountConfig.productDomains[entry.app]);
        }
      }
    }
  });

  it("renders a config the Worker accepts, adding routes only when asked", () => {
    for (const environment of ["dev", "pre", "live"]) {
      const resolved = parseEdgeConfig(renderedEdgeConfig(environment));
      expect(resolved.sites.size).toBe(6);
    }
    expect(renderEdgeConfig(accountConfig, edgeConfig, "dev")).not.toContain("[[routes]]");
    const routed = renderEdgeConfig(accountConfig, edgeConfig, "dev", { includeRoutes: true });
    expect(routed).toContain('pattern = "memotron-mcp.21n.dev/*"\nzone_name = "21n.dev"');
    expect(renderEdgeConfig(accountConfig, edgeConfig, "live", { includeRoutes: true })).toContain(
      'pattern = "api.pointron.app/*"\nzone_name = "pointron.app"'
    );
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
    regions: [{ id: "insouth", authority: "https://account-insouth.memotron.app", ...regionOverrides }],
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
});
