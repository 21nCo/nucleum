import { interfaceContract, type InterfaceApp } from '@nucleum/schema/interfaces';

/** One app's stable hosts and the regional account origins behind them. */
export interface EdgeAppConfig {
  app: InterfaceApp;
  mcpHost: string;
  apiHost: string;
  /** The app's account origin in each region, by region ID. */
  authorities: Record<string, string>;
}

/** The `INTERFACES_EDGE_CONFIG` value, as `scripts/edge-config.mjs` renders it. */
export interface EdgeConfig {
  /** AuthFn namespace of the account Workers, which names the lookup objects. */
  authNamespace: string;
  /** Browser origins the account Workers allow. */
  corsOrigins: string[];
  /** Every region, with the service binding to its account Worker. */
  regions: { id: string; binding: string }[];
  apps: EdgeAppConfig[];
}

/** What one stable host serves: an app's MCP server or its versioned REST API. */
export interface EdgeSite {
  app: InterfaceApp;
  kind: 'mcp' | 'api';
  /** The stable origin, such as `https://mcp.memotron.app`. */
  origin: string;
  authorities: Record<string, string>;
}

/** Parses the Worker's config, refusing one that could not route a request. */
export function parseEdgeConfig(raw: string | undefined): EdgeConfig {
  const config = JSON.parse(raw ?? 'null') as Partial<EdgeConfig> | null;
  if (!config?.authNamespace || !isStringList(config.corsOrigins) || !config.regions?.length || !config.apps?.length) {
    throw new Error('INTERFACES_EDGE_CONFIG is missing or incomplete.');
  }
  const hosts = new Set<string>();
  for (const { app, mcpHost, apiHost, authorities } of config.apps) {
    if (!Object.hasOwn(interfaceContract, app)) throw new Error(`${app} has no public interface.`);
    if (!mcpHost || !apiHost) throw new Error(`${app} has no MCP or API host.`);
    for (const host of [mcpHost, apiHost]) {
      if (URL.parse(`https://${host}`)?.origin !== `https://${host}`) throw new Error(`${host} is not a canonical host.`);
      if (hosts.has(host)) throw new Error(`${host} is the stable host of more than one site.`);
      hosts.add(host);
    }
    for (const { id } of config.regions) {
      if (!authorities[id]?.startsWith('https://')) throw new Error(`${app} has no https origin in ${id}.`);
    }
  }
  return config as EdgeConfig;
}

/** The browser origins a config allows, or none when it cannot be read. Reads them from a config that cannot route too. */
export function readableCorsOrigins(raw: string | undefined): string[] {
  try {
    const origins = (JSON.parse(raw ?? 'null') as Partial<EdgeConfig> | null)?.corsOrigins;
    return isStringList(origins) ? origins : [];
  } catch {
    return [];
  }
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** The sites of a config, by their stable origin. */
export function edgeSites(config: EdgeConfig): Map<string, EdgeSite> {
  return new Map(config.apps.flatMap(({ app, mcpHost, apiHost, authorities }) =>
    ([['mcp', mcpHost], ['api', apiHost]] as const).map(([kind, host]): [string, EdgeSite] => {
      const origin = `https://${host}`;
      return [origin, { app, kind, origin, authorities }];
    })
  ));
}
