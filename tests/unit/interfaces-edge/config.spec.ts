import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  missingSecretsStoreId,
  renderConfig,
  secretStoreBindingsForEnvironment
} from "../../../services/account/scripts/wrangler-config.mjs";
import {
  edgeConfigFor,
  edgeRoutePatterns,
  renderEdgeConfig,
  writeEdgeConfig
} from "../../../services/interfaces-edge/scripts/edge-config.mjs";
import { interfaceApps, interfaceContract } from "@nucleum/schema/interfaces";
import { edgeSites, parseEdgeConfig } from "../../../services/interfaces-edge/src/config";
import worker from "../../../services/interfaces-edge/src/worker";

const services = path.resolve(__dirname, "../../../services");
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(services, file), "utf8"));
const accountConfig = readJson("account/config/environments.json");
const edgeConfig = readJson("interfaces-edge/config/edge.json");
const ENVIRONMENTS = ["dev", "pre", "live"];

/** Matches a URL as Cloudflare does: `*` spans anything, and the query is part of the URL. */
function matchesRoute(pattern: string, url: string): boolean {
  const source = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\/]/g, "\\$&")).join(".*");
  return new RegExp(`^${source}$`).test(url.replace("https://", ""));
}

describe("interfaces edge config", () => {
  it.each(ENVIRONMENTS)("binds every %s region, the lookup store and the shared keyring", (environment) => {
    const toml = renderEdgeConfig(accountConfig, edgeConfig, environment);
    for (const region of ["insouth", "useast", "euwest"]) {
      expect(toml).toContain(
        `[[services]]\nbinding = "ACCOUNT_${region.toUpperCase()}"\nservice = "nucleus-account-${environment}-${region}"`
      );
    }
    expect(toml).toContain(`script_name = "nucleus-account-${environment}-lookup"`);
    expect(toml).toContain(`secret_name = "NUCLEUS_ACCOUNT_${environment.toUpperCase()}_INTERFACES_ROUTING_KEYRING"`);
    expect(toml).not.toContain("[[routes]]");
    const parsed = parseEdgeConfig(JSON.stringify(edgeConfigFor(accountConfig, edgeConfig, environment)));
    expect(edgeSites(parsed).size).toBe(6);
  });

  it("serves the stable hosts and forwards to the regional account hosts", () => {
    const config = edgeConfigFor(accountConfig, edgeConfig, "live");
    expect(config.apps[1]).toEqual({
      app: "memotron",
      mcpHost: "mcp.memotron.app",
      apiHost: "api.memotron.app",
      authorities: {
        insouth: "https://account-insouth.memotron.app",
        useast: "https://account-useast.memotron.app",
        euwest: "https://account-euwest.memotron.app"
      }
    });
    expect(config.corsOrigins).toContain("https://web.memotron.app");
  });

  it("routes every served path, with or without a query, and leaves the legacy API alone", () => {
    const patterns = edgeRoutePatterns({ app: "memotron", mcpHost: "mcp.memotron.app", apiHost: "api.memotron.app" });
    const routed = (url: string) => patterns.some((pattern) => matchesRoute(pattern, url));
    for (const path of [
      "https://mcp.memotron.app/mcp/memotron",
      "https://api.memotron.app/v1/memotron",
      "https://api.memotron.app/v1/memotron/notes",
      "https://api.memotron.app/.well-known/oauth-protected-resource",
      "https://api.memotron.app/.well-known/oauth-protected-resource/v1/memotron"
    ]) {
      expect(routed(path), path).toBe(true);
      expect(routed(`${path}?limit=5`), path).toBe(true);
    }
    expect(routed("https://api.memotron.app/account/n/action")).toBe(false);
    expect(renderEdgeConfig(accountConfig, edgeConfig, "live", { includeRoutes: true }).match(/\[\[routes\]\]/g))
      .toHaveLength(9);
  });

  it("serves and routes exactly the apps of the interface contract", () => {
    const withAccountOnlyProduct = {
      ...accountConfig,
      productDomains: { ...accountConfig.productDomains, timear: "timear.example" }
    };
    const { apps } = edgeConfigFor(withAccountOnlyProduct, edgeConfig, "live");
    expect(apps.map(({ app }: { app: string }) => app).sort()).toEqual([...interfaceApps].sort());
    for (const entry of apps) {
      const { mcpPath, restPath } = interfaceContract[entry.app as keyof typeof interfaceContract];
      for (const url of [`https://${entry.mcpHost}${mcpPath}`, `https://${entry.apiHost}${restPath}`]) {
        expect(edgeRoutePatterns(entry).some((pattern) => matchesRoute(pattern, url)), url).toBe(true);
      }
    }
  });

  it("rejects an unknown environment and a config that cannot route", () => {
    expect(() => edgeConfigFor(accountConfig, edgeConfig, "local")).toThrow(/Unknown interfaces edge environment/);
    expect(() => parseEdgeConfig(undefined)).toThrow(/INTERFACES_EDGE_CONFIG/);
    const config = edgeConfigFor(accountConfig, edgeConfig, "dev");
    config.apps[0].authorities.insouth = "http://account.example";
    expect(() => parseEdgeConfig(JSON.stringify(config))).toThrow(/no https origin in insouth/);
  });

  it.each(["mcpHost", "apiHost"])("rejects a config without an app's %s", (host) => {
    const config = edgeConfigFor(accountConfig, edgeConfig, "dev");
    delete config.apps[0][host];
    expect(() => parseEdgeConfig(JSON.stringify(config))).toThrow(/has no MCP or API host/);
  });

  it.each([
    ["a string", "https://web.memotron.app"],
    ["a list with a number", ["https://web.memotron.app", 1]]
  ])("rejects origins given as %s", (_name, corsOrigins) => {
    const config = { ...edgeConfigFor(accountConfig, edgeConfig, "dev"), corsOrigins };
    expect(() => parseEdgeConfig(JSON.stringify(config))).toThrow(/missing or incomplete/);
  });

  it.each([
    ["two apps", 1, "mcpHost"],
    ["an app's MCP server and API", 0, "apiHost"]
  ] as const)("rejects a host shared by %s", (_name, index, key) => {
    const config = edgeConfigFor(accountConfig, edgeConfig, "dev");
    config.apps[index][key] = config.apps[0].mcpHost;
    expect(() => parseEdgeConfig(JSON.stringify(config))).toThrow(/stable host of more than one site/);
  });

  it.each(["MCP.nucleum.example", "mcp.nucleum.example/path", "not a host"])("rejects the host %s, which no request would match", (host) => {
    const config = edgeConfigFor(accountConfig, edgeConfig, "dev");
    config.apps[0].mcpHost = host;
    expect(() => parseEdgeConfig(JSON.stringify(config))).toThrow(/is not a canonical host/);
  });
});

describe("writing the config", () => {
  it("stops on a placeholder Secrets Store ID", () => {
    vi.stubEnv("ACCOUNT_DEV_SECRETS_STORE_ID", "");
    expect(() => writeEdgeConfig("dev")).toThrow(/set ACCOUNT_DEV_SECRETS_STORE_ID/);
    vi.unstubAllEnvs();
  });
});

describe("account Worker gateway mode", () => {
  it("is off in an environment that does not set it", () => {
    for (const environment of ENVIRONMENTS) {
      const { interfacesRouting: _unset, ...entry } = { interfacesRouting: undefined, ...accountConfig.environments[environment] };
      const config = { ...accountConfig, environments: { ...accountConfig.environments, [environment]: entry } };
      expect(renderConfig(config, environment)).not.toContain("INTERFACES_ROUTING");
    }
  });

  it("turns on the mode and binds the keyring the edge signs with", () => {
    const dev = { ...accountConfig.environments.dev, interfacesRouting: "gateway" };
    const config = { ...accountConfig, environments: { ...accountConfig.environments, dev } };
    expect(renderConfig(config, "dev").match(/ACCOUNT_INTERFACES_ROUTING = "gateway"/g)).toHaveLength(3);
    expect(secretStoreBindingsForEnvironment(config, "dev")).toContainEqual(expect.objectContaining({
      binding: "INTERFACES_ROUTING_KEYRING",
      secretName: "NUCLEUS_ACCOUNT_DEV_INTERFACES_ROUTING_KEYRING"
    }));
    dev.interfacesRouting = "on";
    expect(() => renderConfig(config, "dev")).toThrow(/interfacesRouting must be direct or gateway/);
  });
});

describe("account Worker routing mode", () => {
  it.each([
    ["requires a Secrets Store ID for the keyring alone", "gateway", /replace secretsStoreId/],
    ["needs no Secrets Store ID without any secret", "direct", null]
  ])("%s", (_name, interfacesRouting, expected) => {
    const dev = { interfacesRouting, secretsStoreId: "REPLACE_WITH_FAKE_STORE_ID" };
    const missing = missingSecretsStoreId({ environments: { dev }, secretsStore: { names: {} } }, "dev");
    if (expected) expect(missing).toMatch(expected);
    else expect(missing).toBeNull();
  });

  it("refuses an explicit null", () => {
    const dev = { ...accountConfig.environments.dev, interfacesRouting: null };
    const config = { ...accountConfig, environments: { ...accountConfig.environments, dev } };
    expect(() => renderConfig(config, "dev")).toThrow(/interfacesRouting must be direct or gateway/);
  });
});

describe("interfaces edge Worker", () => {
  const url = "https://mcp.memotron.app/.well-known/oauth-protected-resource";

  it("answers from its rendered config", async () => {
    const response = await worker.fetch(new Request(url), {
      INTERFACES_EDGE_CONFIG: JSON.stringify(edgeConfigFor(accountConfig, edgeConfig, "live")),
      AUTHFN_REGION_LOOKUP: {} as DurableObjectNamespace
    });
    expect(await response.json()).toMatchObject({ resource: "https://mcp.memotron.app/mcp/memotron" });
  });

  it("answers a readable 503 without its lookup store", async () => {
    const response = await worker.fetch(new Request("https://mcp.memotron.app/mcp/memotron", {
      headers: { origin: "https://web.memotron.app", authorization: "Bearer fake-token" }
    }), {
      INTERFACES_EDGE_CONFIG: JSON.stringify(edgeConfigFor(accountConfig, edgeConfig, "live")),
      INTERFACES_ROUTING_KEYRING: JSON.stringify({ active: { keyId: "test", secret: "fake-secret-".repeat(4) } })
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("access-control-allow-origin")).toBe("https://web.memotron.app");
  });

  it.each(ENVIRONMENTS)("answers the desktop app's preflight and lets it read an edge error in %s", async (environment) => {
    const origin = "tauri://localhost";
    const config = edgeConfigFor(accountConfig, edgeConfig, environment);
    expect(config.corsOrigins).toContain(origin);
    const env = {
      INTERFACES_EDGE_CONFIG: JSON.stringify(config),
      INTERFACES_ROUTING_KEYRING: JSON.stringify({ active: { keyId: "test", secret: "fake-secret-".repeat(4) } })
    };
    const resource = `https://${config.apps[0].mcpHost}/mcp/${config.apps[0].app}`;
    const preflight = await worker.fetch(new Request(resource, {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "authorization" }
    }), env);
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
    expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");
    const error = await worker.fetch(new Request(resource, { method: "POST", headers: { origin } }), env);
    expect(error.status).toBe(401);
    expect(error.headers.get("access-control-allow-origin")).toBe(origin);
  });

  it("answers 503 without its config", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await worker.fetch(new Request(url), {})).status).toBe(503);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it.each([
    ["a config that names its origins but no regions", { corsOrigins: ["https://web.memotron.app"] }, "https://web.memotron.app"],
    ["a config whose origins are not a list", { corsOrigins: "https://web.memotron.app" }, null]
  ])("answers 503 with the CORS headers it can for %s", async (_name, config, allowed) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const env = { INTERFACES_EDGE_CONFIG: JSON.stringify(config) };
    const from = (origin: string) => worker.fetch(new Request(url, { headers: { origin } }), env);
    const response = await from("https://web.memotron.app");
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(response.headers.get("access-control-allow-origin")).toBe(allowed);
    expect((await from("https://other.example")).headers.get("access-control-allow-origin")).toBeNull();
    error.mockRestore();
  });
});
