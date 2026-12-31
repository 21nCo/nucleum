import { spawnSync } from "node:child_process";
import { accountSettings } from "../../../tools/devroll-addresses.mjs";

const servers = {
  serve: ["run", "dev"],
  "serve:env-file": ["run", "dev:local"],
  "serve:memory": ["exec", "--offline", "--", "tsx", "src/testing/serve-memory.ts"]
};

const env = { ...process.env };
const command = process.argv[2];
const usesCopyPostgres = command === "serve" || !Object.hasOwn(servers, command);

if (usesCopyPostgres) {
  const password = env.POSTGRES_PASSWORD;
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
}
delete env.POSTGRES_PASSWORD;

if (Object.hasOwn(servers, command)) {
  Object.assign(env, accountSettings(env));
  if (command === "serve:memory") env.ACCOUNT_MEMORY_AUTHORITY = env.ACCOUNT_AUTHORITY;
}

const result = spawnSync("npm", servers[command] ?? ["run", command], {
  env,
  stdio: "inherit"
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
