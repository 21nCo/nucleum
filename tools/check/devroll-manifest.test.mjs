import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build, createServer as createViteServer, resolveConfig } from "vite";
import fetchJsonPlugin from "../../apps/fetch-json-data.js";
import { renderConfig } from "../../services/account/scripts/wrangler-config.mjs";
import { localDebugSinkOrigins } from "../devroll-debug-sink.mjs";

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

test("the standalone worktree profile runs Nucleum in dev mode", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "devroll.config.json"), "utf8")
  );
  const profile = manifest.profiles["worktree-local-node"];
  assert.ok(profile.processes.includes("worktree-app"));
  assert.equal(manifest.processes["worktree-app"].env?.VITE_ENV, "dev");
});

test("devroll.config.json preserves Caddyfile path routes and preferred upstream ports on worktree hosts", () => {
  const caddySource = fs.readFileSync(path.join(root, "Caddyfile"), "utf8");
  const caddyRoutes = parseCaddyfileRoutes(caddySource);
  assert.ok(caddyRoutes.length >= 18, "Expected all Caddyfile hosts and debug-sink routes");

  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "devroll.config.json"), "utf8")
  );
  assert.equal(manifest.version, 1);
  assert.equal(manifest.project?.id, "nucleum");
  assert.ok(manifest.ports && typeof manifest.ports === "object");
  assert.ok(manifest.processes && typeof manifest.processes === "object");
  assert.ok(manifest.hostnames && typeof manifest.hostnames === "object");
  assert.ok(manifest.profiles && typeof manifest.profiles === "object");

  const worktreeRoutes = Object.entries(manifest.hostnames)
    .filter(([, spec]) => Boolean(spec.hostname))
    .map(([name, spec]) => ({ name, spec }));

  for (const { name, spec } of worktreeRoutes) {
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
      spec.domain,
      undefined,
      `Worktree route ${name} must not request a registered domain`
    );
    assert.equal(
      spec.tls,
      "off",
      `Worktree route ${name} must use HTTP`
    );
    assert.ok(
      manifest.ports[spec.target],
      `Route ${name} target port ${spec.target} must exist`
    );
  }

  for (const expected of caddyRoutes) {
    const [label, product] = expected.host.split(".");
    const hostname = `${label}.${product}-{instance}.localhost`;
    const match = worktreeRoutes.find(({ spec }) => {
      const routePath = (spec.path ?? "/").replace(/\/$/, "") || "/";
      const expectedPath = expected.path.replace(/\/$/, "") || "/";
      return (
        spec.hostname === hostname &&
        routePath === expectedPath &&
        Boolean(spec.stripPrefix) === expected.stripPrefix
      );
    });
    assert.ok(
      match,
      `Missing Devroll worktree route for ${expected.host}${expected.path} (stripPrefix=${expected.stripPrefix})`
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
      const exactBareRoute = worktreeRoutes.find(({ spec }) => {
        const routePath = (spec.path ?? "/").replace(/\/$/, "") || "/";
        const expectedPath = expected.path.replace(/\/$/, "") || "/";
        return (
          spec.hostname === hostname &&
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

test("devroll.config.json references resolve cleanly and follow loopback and secret hygiene", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "devroll.config.json"), "utf8")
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

test("Vite app configs allow local, debug-pre, and .localhost Devroll routes", () => {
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
        `${file} must allow Devroll host ${host}`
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

/** Starts a loopback-only test server on an unused port and registers teardown. */
async function listen(t, listener) {
  const server = createHttpServer(listener);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

/** Creates an app root with the same output-path layout as the product apps. */
async function viteFixture(t, respond) {
  const isViteSetting = (key) => key === "NODE_ENV" || key.startsWith("VITE_");
  const inherited = Object.entries(process.env).filter(([key]) => isViteSetting(key));
  const clearViteEnv = () => {
    for (const key of Object.keys(process.env)) {
      if (isViteSetting(key)) delete process.env[key];
    }
  };
  clearViteEnv();
  t.after(() => {
    clearViteEnv();
    Object.assign(process.env, Object.fromEntries(inherited));
  });
  const project = await fsp.mkdtemp(path.join(os.tmpdir(), "nucleum-devroll-test-"));
  t.after(() => fsp.rm(project, { recursive: true, force: true }));
  const appRoot = path.join(project, "apps", "nucleus");
  await fsp.mkdir(appRoot, { recursive: true });
  t.mock.method(process, "cwd", () => appRoot);
  const upstream = await listen(t, respond);
  for (const mode of ["alpha", "beta"]) {
    await fsp.writeFile(path.join(appRoot, `.env.${mode}`), `VITE_STATIC_URL=${upstream}\nVITE_PRODUCT=${mode}\n`);
  }
  return {
    appRoot,
    output: path.join(project, "product.json"),
    viteOptions: { root: appRoot, configFile: false, logLevel: "silent" }
  };
}

test("Vite JSON imports and asset URLs use the data fetched by their own server", async (t) => {
  const title = "quotes \" and backslash \\ and separators \u2028\u2029";
  const payload = (product) => `{"product":${JSON.stringify(product)},"title":${JSON.stringify(title)},"nested":{"__proto__":{"own":true}}}`;
  const { viteOptions } = await viteFixture(t, (request, response) => {
    const product = ["alpha", "beta"].find((name) => request.url === `/${name}/live.json`);
    response.writeHead(product ? 200 : 404, { "content-type": "application/json" });
    response.end(product && payload(product));
  });
  const startVite = async (mode) => {
    const vite = await createViteServer({
      ...viteOptions,
      mode,
      base: "/preview/",
      plugins: [fetchJsonPlugin("product.json")],
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { middlewareMode: true, ws: false, watch: null }
    });
    t.after(() => vite.close());
    const url = await listen(t, vite.middlewares);
    return { vite, url };
  };
  const servers = await Promise.all([startVite("alpha"), startVite("beta")]);

  for (const [index, { vite, url }] of servers.entries()) {
    const product = index === 0 ? "alpha" : "beta";
    const load = async (query) => (await vite.ssrLoadModule(`$lib/product.json${query}`)).default;
    const data = await load("?t=1234567890123&v=abc123");
    assert.equal(data.product, product);
    assert.equal(data.title, title);
    assert.ok(Object.hasOwn(data.nested, "__proto__"));
    assert.deepEqual(data.nested.__proto__, { own: true });
    assert.equal(Object.getPrototypeOf(data.nested), Object.prototype);

    const raw = await load("?import&raw&t=1234567890123&v=abc123");
    assert.equal(raw, JSON.stringify(JSON.parse(payload(product)), null, 2));
    const assetPath = await load("?t=1234567890123&url&v=abc123");
    assert.match(assetPath, /^\/preview\//);
    const asset = await fetch(new URL(assetPath, url));
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("content-type"), /^application\/json/);
    assert.equal(await asset.text(), raw);
    assert.equal(await load("?url&no-inline"), assetPath);
    const inline = await load("?inline&v=abc123&url&t=1234567890123");
    assert.match(inline, /^data:application\/json;base64,/);
    assert.equal(await (await fetch(inline)).text(), raw);

    const resolver = vite.environments.client.pluginContainer;
    for (const query of ["worker", "raw&worker", "url&worker", "custom=1"]) {
      assert.equal(await resolver.resolveId(`$lib/product.json?${query}`), null);
    }
  }
});

for (const { name, query = "url", options, expected } of [
  { name: "a root base", options: { base: "/" }, expected: (file) => `"/${file}"` },
  { name: "a nested base", options: { base: "/preview/" }, expected: (file) => `"/preview/${file}"` },
  { name: "a CDN base", options: { base: "https://cdn.example.test/app/" }, expected: (file) => `"https://cdn.example.test/app/${file}"` },
  { name: "a relative base", options: { base: "./" }, expected: (file) => `new URL("${path.posix.basename(file)}", import.meta.url).href` },
  { name: "the no-inline query", query: "url&no-inline", options: { base: "/" }, expected: (file) => `"/${file}"` },
  {
    name: "renderBuiltUrl",
    options: { experimental: { renderBuiltUrl: (file) => `https://assets.example.test/${file}` } },
    expected: (file) => `"https://assets.example.test/${file}"`
  }
]) {
  test(`Vite builds a separate JSON asset whose URL follows ${name}`, async (t) => {
    const { appRoot, viteOptions } = await viteFixture(t, (_request, response) => response.end('{"product":"alpha"}'));
    const entry = path.join(appRoot, "entry.js");
    await fsp.writeFile(entry, `export { default as data } from "$lib/product.json?${query}";`);
    const result = await build({
      ...viteOptions,
      ...options,
      mode: "alpha",
      plugins: [fetchJsonPlugin("product.json")],
      build: { write: false, minify: false, manifest: true, rollupOptions: { input: entry, preserveEntrySignatures: "strict" } }
    });
    const asset = result.output.find((item) => item.type === "asset" && item.names.includes("product.json"));
    const manifest = JSON.parse(result.output.find((item) => item.fileName === ".vite/manifest.json").source);
    assert.equal(manifest["../../product.json"].file, asset.fileName);
    const entryChunk = result.output.find((item) => item.type === "chunk" && item.isEntry);
    assert.match(asset?.fileName, /^assets\/product-.*\.json$/);
    assert.equal(JSON.parse(asset.source).product, "alpha");
    assert.ok(entryChunk.code.includes(expected(asset.fileName)), entryChunk.code);
  });
}

test("a failed metadata fetch retries and replaces the previous file by renaming a sibling temporary file", async (t) => {
  let requests = 0;
  const { output, viteOptions } = await viteFixture(t, (_request, response) => {
    if (++requests === 1) response.writeHead(503);
    response.end('{"product":"alpha"}');
  });
  const plugin = fetchJsonPlugin("product.json");
  plugin.configResolved(await resolveConfig({ ...viteOptions, mode: "alpha" }, "serve"));
  await fsp.writeFile(output, "old contents");
  await assert.rejects(plugin.buildStart(), /503/);
  assert.equal(await fsp.readFile(output, "utf8"), "old contents");

  const rename = fsp.rename;
  const trackedRename = t.mock.method(fsp, "rename", async (temporary, destination) => {
    assert.equal(destination, output);
    assert.equal(path.dirname(temporary), path.dirname(output));
    assert.match(temporary, /\.tmp$/);
    assert.equal(await fsp.readFile(destination, "utf8"), "old contents");
    assert.equal(JSON.parse(await fsp.readFile(temporary, "utf8")).product, "alpha");
    return rename(temporary, destination);
  });
  await plugin.buildStart();
  assert.equal(requests, 2);
  assert.equal(trackedRename.mock.callCount(), 1);
  assert.equal(JSON.parse(await fsp.readFile(output, "utf8")).product, "alpha");
  assert.ok(!(await fsp.readdir(path.dirname(output))).some((file) => file.endsWith(".tmp")));
});

test("fetch-json-data rejects output paths outside its project root", (t) => {
  t.mock.method(process, "cwd", () => path.join(root, "apps", "nucleus"));
  assert.throws(() => fetchJsonPlugin("../outside.json"), /Path traversal attempt detected/);
});

test("the debug-sink dev process allows only exact local origins on the selected HTTPS ports", () => {
  const { processes } = JSON.parse(fs.readFileSync(path.join(root, "devroll.config.json"), "utf8"));
  const debugSink = processes["debug-sink"];
  assert.ok(debugSink.envAllowlist.includes("DEBUG_SINK_LOCAL_HTTPS_PORT"));
  assert.equal(path.resolve(root, debugSink.cwd, debugSink.command[1]), fileURLToPath(new URL("../devroll-debug-sink.mjs", import.meta.url)));
  const defaults = localDebugSinkOrigins().split(",");
  const custom = localDebugSinkOrigins("18443").split(",");
  const hosts = ["local.nucleum.app", "local.memotron.app", "local.pointron.app"];
  assert.deepEqual(defaults, ["", ":8443"].flatMap((port) => hosts.map((host) => `https://${host}${port}`)));
  assert.deepEqual(custom.filter((origin) => !defaults.includes(origin)), hosts.map((host) => `https://${host}:18443`));
  assert.equal(localDebugSinkOrigins("443"), localDebugSinkOrigins());
  assert.throws(() => localDebugSinkOrigins("65536"), /must be a TCP port/);
});
