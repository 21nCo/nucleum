import { readFileSync } from "node:fs";
import { localRouteHostname } from "@devroll/dev/core";

const manifest = JSON.parse(readFileSync(new URL("../devroll.config.json", import.meta.url), "utf8"));

/**
 * Returns the port of Devroll's HTTP proxy, which every page and account address carries.
 * @param {Record<string, string | undefined>} env
 */
function proxyHttpPort(env) {
  const port = Number(env.ACCOUNT_LOCAL_HTTP_PORT ?? (process.platform === "darwin" ? 8080 : 80));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("ACCOUNT_LOCAL_HTTP_PORT must match the Devroll proxy HTTP port.");
  }
  return port;
}

/**
 * Lists the proxy routes that the running profile gives this copy.
 * @param {Record<string, string | undefined>} env
 */
function copyRoutes(env) {
  const port = proxyHttpPort(env);
  const instance = env.DEVFN_INSTANCE_ID;
  if (!instance) throw new Error("DEVFN_INSTANCE_ID is missing. Start this through Devroll.");
  return Object.entries(manifest.hostnames)
    .filter(([, route]) => !route.profiles || route.profiles.includes(env.DEVFN_PROFILE))
    .map(([name, route]) => {
      const hostname = localRouteHostname(route, name, manifest.project.id, instance);
      return { target: route.target, hostname, origin: new URL(`http://${hostname}:${port}`).origin };
    });
}

/**
 * Returns the origins of an app's pages in this copy, or none outside Devroll.
 * `app` is the app's port name in the manifest; its `-pre` variant counts too.
 * @param {Record<string, string | undefined>} env
 * @param {string} app
 */
export function copyPageOrigins(env, app) {
  if (!env.DEVFN_INSTANCE_ID) return [];
  return copyRoutes(env)
    .filter(({ target }) => target === app || target === `${app}-pre`)
    .map(({ origin }) => origin);
}

/**
 * Returns the account service settings that belong to this copy: its authority,
 * the pages it allows, its cookies, and one region record per account host. The
 * first record is the default one. Only `local.` pages may use the account
 * service; `debug-pre.` pages stay without an account backend.
 * @param {Record<string, string | undefined>} env
 */
export function accountSettings(env) {
  const routes = copyRoutes(env);
  const origins = new Set(routes.filter(({ hostname }) => hostname.startsWith("local.")).map(({ origin }) => origin));
  const records = new Map();
  for (const { hostname, origin } of routes) {
    const regionId = /^account-([a-z0-9]+)-local\./.exec(hostname)?.[1];
    if (!regionId) continue;
    const domain = hostname.slice(hostname.indexOf("."));
    records.set(hostname, { regionId, authority: origin, hosts: [hostname], domain, cookie: { domain } });
  }
  const regions = [...records.values()];
  if (origins.size === 0 || regions.length === 0) {
    throw new Error(`Devroll profile ${env.DEVFN_PROFILE} has no account service routes.`);
  }
  return {
    ACCOUNT_AUTHORITY: regions[0].authority,
    ACCOUNT_CORS_ORIGINS: [...origins].join(","),
    ACCOUNT_COOKIE_DOMAIN: regions[0].domain,
    ACCOUNT_REGIONS_JSON: JSON.stringify(regions),
    AUTHFN_COOKIE_PREFIX: "nucleus_local",
    AUTHFN_COOKIE_SECURE: "false"
  };
}
