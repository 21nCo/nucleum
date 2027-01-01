import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { accountSettings } from "./devroll-addresses.mjs";
import { localBrowserOrigins } from "../services/account/scripts/wrangler-config.mjs";

const accountConfig = JSON.parse(
  fs.readFileSync(new URL("../services/account/config/environments.json", import.meta.url), "utf8")
);

/** Parses a TCP port setting and returns it in canonical decimal form. */
function parsePort(name, value) {
  const port = Number(value);
  if (!/^\d{1,5}$/.test(value) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a TCP port between 1 and 65535`);
  }
  return String(port);
}

/** Returns the exact browser origins for the default and selected DevFn HTTPS ports. */
export function localDebugSinkOrigins(httpsPort) {
  const selectedPort = httpsPort?.trim();
  return localBrowserOrigins(
    accountConfig,
    selectedPort && parsePort("DEBUG_SINK_LOCAL_HTTPS_PORT", selectedPort)
  ).join(",");
}

/**
 * Returns the browser origins the sink allows: the pages of the running copy
 * under Devroll, and otherwise the local HTTPS product hosts.
 */
export function debugSinkOrigins(env) {
  return env.DEVFN_INSTANCE_ID
    ? accountSettings(env).ACCOUNT_CORS_ORIGINS
    : localDebugSinkOrigins(env.DEBUG_SINK_LOCAL_HTTPS_PORT);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const require = createRequire(new URL("../services/debug-sink/package.json", import.meta.url));
  const origins = debugSinkOrigins(process.env);
  const args = [
    require.resolve("wrangler/bin/wrangler.js"),
    "dev",
    "--ip", "127.0.0.1",
    "--port", parsePort("The debug-sink port argument", process.argv[2]),
    "--var", `ALLOWED_ORIGINS:${origins}`
  ];
  const child = spawn(process.execPath, args, { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => child.kill(signal));
  }
  child.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.on("exit", (code, signal) => {
    process.exitCode = code ?? 128 + os.constants.signals[signal];
  });
}
