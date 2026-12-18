import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { renderConfig } from "../../services/account/scripts/wrangler-config.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);

/**
 * Extracts concrete site hosts, path-specific reverse-proxy routes, and upstream
 * ports from the checked-in repository Caddyfile.
 */
function parseCaddyfileRoutes(source) {
  const routes = [];
  const lines = source.split(/\r?\n/);
  let currentHosts = null;
  let currentPath = null;
  let blockDepth = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    if (blockDepth === 0) {
      if (line.startsWith("(") && line.endsWith("{")) {
        blockDepth = 1;
        currentHosts = null;
        continue;
      }
      if (line.endsWith("{")) {
        const header = line.slice(0, -1).trim();
        currentHosts = header
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);
        currentPath = null;
        blockDepth = 1;
      }
      continue;
    }

    const opens = (line.match(/\{/g) ?? []).length;
    const closes = (line.match(/\}/g) ?? []).length;

    if (currentHosts) {
      const handlePath = /^handle_path\s+([^\s{]+)\s*\{$/.exec(line);
      if (handlePath) {
        const rawPattern = handlePath[1];
        currentPath = {
          path: rawPattern.replace(/\/\*$/, "") || "/",
          stripPrefix: true,
          descendantsOnly: rawPattern.endsWith("/*")
        };
      }

      const viteImport = /^import\s+vite_dev\s+(\d+)$/.exec(line);
      if (viteImport) {
        for (const host of currentHosts) {
          routes.push({
            host,
            path: "/",
            stripPrefix: false,
            descendantsOnly: false,
            port: Number(viteImport[1])
          });
        }
      }

      const reverseProxy = /^reverse_proxy\s+(?:localhost|127\.0\.0\.1):(\d+)$/.exec(
        line
      );
      if (reverseProxy) {
        for (const host of currentHosts) {
          routes.push({
            host,
            path: currentPath?.path ?? "/",
            stripPrefix: currentPath?.stripPrefix ?? false,
            descendantsOnly: currentPath?.descendantsOnly ?? false,
            port: Number(reverseProxy[1])
          });
        }
      }
    }

    blockDepth += opens - closes;
    if (blockDepth <= 1) {
      currentPath = null;
    }
    if (blockDepth <= 0) {
      blockDepth = 0;
      currentHosts = null;
      currentPath = null;
    }
  }

  return routes;
}

test("devfn.config.json covers every Caddyfile host, path route, and preferred upstream port", () => {
  const caddySource = fs.readFileSync(path.join(root, "Caddyfile"), "utf8");
  const caddyRoutes = parseCaddyfileRoutes(caddySource);
  assert.ok(caddyRoutes.length >= 18, "Expected all Caddyfile hosts and debug-sink routes");

  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "devfn.config.json"), "utf8")
  );
  assert.equal(manifest.version, 1);
  assert.equal(manifest.project?.id, "nucleum");
  assert.ok(manifest.ports && typeof manifest.ports === "object");
  assert.ok(manifest.processes && typeof manifest.processes === "object");
  assert.ok(manifest.hostnames && typeof manifest.hostnames === "object");
  assert.ok(manifest.profiles && typeof manifest.profiles === "object");

  const exactRoutes = Object.entries(manifest.hostnames)
    .filter(([, spec]) => Boolean(spec.domain))
    .map(([name, spec]) => ({ name, spec }));

  for (const { name, spec } of exactRoutes) {
    assert.match(
      name,
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/,
      `Route key ${name} must be DNS-safe`
    );
    assert.ok(
      name.length <= 40,
      `Route key ${name} must be at most 40 characters`
    );
    assert.equal(
      spec.exact,
      true,
      `Registered domain route ${name} must declare exact: true`
    );
    assert.equal(
      spec.tls,
      undefined,
      `Registered domain route ${name} must inherit TLS from domain registration`
    );
    assert.ok(
      manifest.ports[spec.target],
      `Route ${name} target port ${spec.target} must exist`
    );
  }

  for (const expected of caddyRoutes) {
    const match = exactRoutes.find(({ spec }) => {
      const routePath = (spec.path ?? "/").replace(/\/$/, "") || "/";
      const expectedPath = expected.path.replace(/\/$/, "") || "/";
      return (
        spec.domain === expected.host &&
        routePath === expectedPath &&
        Boolean(spec.stripPrefix) === expected.stripPrefix
      );
    });
    assert.ok(
      match,
      `Missing DevFn exact route for ${expected.host}${expected.path} (stripPrefix=${expected.stripPrefix})`
    );
    assert.equal(
      manifest.ports[match.spec.target].preferred,
      expected.port,
      `Preferred port for ${expected.host}${expected.path} must match Caddyfile (${expected.port})`
    );
    if (expected.descendantsOnly) {
      const fallbackRoute = caddyRoutes.find(
        (candidate) =>
          candidate.host === expected.host &&
          candidate.path === "/" &&
          !candidate.stripPrefix
      );
      assert.ok(fallbackRoute, `Expected root fallback route for ${expected.host}`);
      const exactBareRoute = exactRoutes.find(({ spec }) => {
        const routePath = (spec.path ?? "/").replace(/\/$/, "") || "/";
        const expectedPath = expected.path.replace(/\/$/, "") || "/";
        return (
          spec.domain === expected.host &&
          routePath === expectedPath &&
          spec.match === "exact" &&
          !spec.stripPrefix
        );
      });
      assert.ok(
        exactBareRoute,
        `Missing exact route keeping bare ${expected.host}${expected.path} on the fallback backend`
      );
      assert.equal(
        manifest.ports[exactBareRoute.spec.target].preferred,
        fallbackRoute.port,
        `Bare ${expected.host}${expected.path} must stay on fallback port ${fallbackRoute.port}`
      );
    }
  }
});

test("devfn.config.json references resolve cleanly and follow loopback and secret hygiene", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "devfn.config.json"), "utf8")
  );

  assert.ok(
    manifest.profiles[manifest.defaultProfile],
    `defaultProfile ${manifest.defaultProfile} must exist in profiles`
  );

  for (const [portName, portSpec] of Object.entries(manifest.ports)) {
    assert.equal(
      portSpec.exposure,
      "loopback",
      `Port ${portName} must remain loopback-only`
    );
    assert.equal(
      portSpec.exact,
      undefined,
      `Port ${portName} should be leased by preference so worktrees can coexist`
    );
  }

  const secretKeyPattern = /(?:SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|DATABASE_URL|ENCRYPTION_KEY)/i;

  for (const [processName, processSpec] of Object.entries(manifest.processes)) {
    for (const portName of processSpec.ports ?? []) {
      assert.ok(
        manifest.ports[portName],
        `Process ${processName} references unknown port ${portName}`
      );
    }
    if (processSpec.health?.port) {
      assert.ok(
        (processSpec.ports ?? []).includes(processSpec.health.port),
        `Process ${processName} health port must be owned by that process`
      );
    }
    for (const key of Object.keys(processSpec.env ?? {})) {
      assert.doesNotMatch(
        key,
        secretKeyPattern,
        `Process ${processName} must not place sensitive key ${key} in literal env`
      );
    }
    const allowlist = new Set(processSpec.envAllowlist ?? []);
    for (const secretKey of processSpec.secretEnv ?? []) {
      assert.ok(
        allowlist.has(secretKey),
        `Process ${processName} secretEnv key ${secretKey} must also be in envAllowlist`
      );
    }
  }

  for (const [profileName, profileSpec] of Object.entries(manifest.profiles)) {
    const selectedPorts = new Set();
    for (const processName of profileSpec.processes ?? []) {
      const processSpec = manifest.processes[processName];
      assert.ok(
        processSpec,
        `Profile ${profileName} references unknown process ${processName}`
      );
      for (const portName of processSpec.ports ?? []) {
        selectedPorts.add(portName);
      }
    }

    for (const [routeName, routeSpec] of Object.entries(manifest.hostnames)) {
      const included =
        !routeSpec.profiles || routeSpec.profiles.includes(profileName);
      if (included) {
        assert.ok(
          selectedPorts.has(routeSpec.target),
          `Profile ${profileName} selects route ${routeName} whose target port ${routeSpec.target} is not owned by a selected process`
        );
      }
    }
  }
  for (const processName of ["nucleum-pre", "pointron-pre", "memotron-pre"]) {
    assert.equal(
      manifest.processes[processName]?.env?.VITE_ENV,
      "pre",
      `Process ${processName} must set VITE_ENV=pre for debug-pre account resolution`
    );
  }

  assert.ok(
    !(manifest.processes["debug-sink"]?.command ?? []).some((arg) =>
      String(arg).includes("DEBUG_SINK_ALLOW_UNAUTHENTICATED")
    ),
    "debug-sink must stay fail-closed by default instead of enabling unauthenticated mode"
  );
});

test("Vite app configs allow local, debug-pre, and .localhost DevFn routes", () => {
  const expectedByApp = [
    {
      file: "apps/nucleus/vite.config.ts",
      hosts: ["local.nucleum.app", "debug-pre.nucleum.app", ".localhost"]
    },
    {
      file: "apps/pointron/vite.config.ts",
      hosts: ["local.pointron.app", "debug-pre.pointron.app", ".localhost"]
    },
    {
      file: "apps/memotron/vite.config.ts",
      hosts: ["local.memotron.app", "debug-pre.memotron.app", ".localhost"]
    }
  ];

  for (const { file, hosts } of expectedByApp) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    for (const host of hosts) {
      assert.ok(
        source.includes(`"${host}"`),
        `${file} must allow DevFn host ${host}`
      );
    }
  }
});

test("account Worker config allows :8443 local origins and optional local HTTPS port authority", () => {
  const environments = JSON.parse(
    fs.readFileSync(
      path.join(root, "services/account/config/environments.json"),
      "utf8"
    )
  );

  const localDefault = renderConfig(environments, "local", { localHttpsPort: "443" });
  assert.match(localDefault, /https:\/\/local\.nucleum\.app:8443/);
  assert.match(localDefault, /https:\/\/local\.memotron\.app:8443/);
  assert.match(localDefault, /https:\/\/local\.pointron\.app:8443/);
  assert.match(
    localDefault,
    /ACCOUNT_AUTHORITY = "https:\/\/account-insouth-local\.nucleum\.app"/
  );

  const local8443 = renderConfig(environments, "local", { localHttpsPort: "8443" });
  assert.match(
    local8443,
    /ACCOUNT_AUTHORITY = "https:\/\/account-insouth-local\.nucleum\.app:8443"/
  );

  const devRendered = renderConfig(environments, "dev");
  assert.match(devRendered, /https:\/\/local\.nucleum\.app:8443/);

  const liveRendered = renderConfig(environments, "live");
  assert.doesNotMatch(liveRendered, /:8443/);
});

test("fetch-json-data plugin isolates concurrent Vite servers via a virtual JS module", () => {
  const source = fs.readFileSync(
    path.join(root, "apps/fetch-json-data.js"),
    "utf8"
  );
  assert.match(source, /enforce:\s*"pre"/);
  assert.match(source, /\\0virtual:fetch-json-data:.*\.js/);
  assert.match(source, /resolveId\(source,\s*importer\)/);
  assert.match(source, /async load\(id\)/);
  assert.match(source, /fs\.rename\(tempPath,\s*fullOutputPath\)/);
});
