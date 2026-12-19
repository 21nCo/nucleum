import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const localHosts = ["local.nucleum.app", "local.memotron.app", "local.pointron.app"];

/** Returns the exact browser origins for the default and selected DevFn HTTPS ports. */
export function localDebugSinkOrigins(httpsPort) {
  const ports = new Set([443, 8443]);
  const selectedPort = httpsPort?.trim();
  if (selectedPort) {
    const port = Number(selectedPort);
    if (!/^\d{1,5}$/.test(selectedPort) || port < 1 || port > 65535) {
      throw new Error("DEBUG_SINK_LOCAL_HTTPS_PORT must be a TCP port between 1 and 65535");
    }
    ports.add(port);
  }
  return localHosts.flatMap((host) =>
    [...ports].map((port) => `https://${host}${port === 443 ? "" : `:${port}`}`)
  ).join(",");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const require = createRequire(new URL("../services/debug-sink/package.json", import.meta.url));
  const origins = localDebugSinkOrigins(process.env.DEBUG_SINK_LOCAL_HTTPS_PORT);
  const args = [
    require.resolve("wrangler/bin/wrangler.js"),
    "dev",
    "--ip", "127.0.0.1",
    "--port", process.argv[2],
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
    process.exitCode = code ?? (signal === "SIGINT" ? 130 : 143);
  });
}
