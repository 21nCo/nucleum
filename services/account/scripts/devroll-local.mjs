import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { localRouteHostname } from "@devroll/dev/core";

const env = { ...process.env };
const password = env.POSTGRES_PASSWORD;
const command = process.argv[2];
if (!password) throw new Error("Set POSTGRES_PASSWORD to the local Postgres password.");

for (const [resource, variable] of [
  ["AUTH_DB", "DATABASE_URL"],
  ["DATA_DB", "DATAFN_DATABASE_URL"]
]) {
  const endpoint = env[`DEVFN_RESOURCE_${resource}_URL`];
  if (!endpoint) continue;
  const url = new URL(endpoint);
  url.username = "postgres";
  url.password = password;
  env[variable] = url.href;
}
delete env.POSTGRES_PASSWORD;

if (command === "serve") {
  const manifest = JSON.parse(
    readFileSync(new URL("../../../devroll.config.json", import.meta.url), "utf8")
  );
  const proxyPort = Number(env.ACCOUNT_LOCAL_HTTP_PORT ?? (process.platform === "darwin" ? 8080 : 80));
  if (!Number.isInteger(proxyPort) || proxyPort < 1 || proxyPort > 65535) {
    throw new Error("ACCOUNT_LOCAL_HTTP_PORT must match the Devroll proxy HTTP port.");
  }
  const appHost = localRouteHostname(
    manifest.hostnames["worktree-app"], "worktree-app", manifest.project.id, env.DEVFN_INSTANCE_ID
  );
  const accountHost = localRouteHostname(
    manifest.hostnames["worktree-account"], "worktree-account", manifest.project.id, env.DEVFN_INSTANCE_ID
  );
  env.ACCOUNT_AUTHORITY = new URL(`http://${accountHost}:${proxyPort}`).origin;
  env.ACCOUNT_CORS_ORIGINS = new URL(`http://${appHost}:${proxyPort}`).origin;
  env.ACCOUNT_COOKIE_DOMAIN = appHost.slice(appHost.indexOf("."));
  env.AUTHFN_COOKIE_PREFIX = "nucleus_local";
}

const result = spawnSync("npm", ["run", command === "serve" ? "dev" : command], {
  env,
  stdio: "inherit"
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
