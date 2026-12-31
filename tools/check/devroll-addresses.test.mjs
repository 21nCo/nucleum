import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "devroll.config.json"), "utf8"));
const products = ["nucleum", "memotron", "pointron"];
const instance = "000000000001";

/** Creates a folder for one test and removes it afterwards. */
function temporaryFolder(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nucleum-devroll-addresses-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** Writes an executable shell script. */
function writeCommand(folder, name, body) {
  fs.writeFileSync(path.join(folder, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

/** Runs a manifest process with stand-ins for npm and returns the environment its server would get. */
function startedEnvironment(t, processName, profile, extra = {}) {
  const spec = manifest.processes[processName];
  const bin = temporaryFolder(t);
  writeCommand(bin, "npm", 'exec "$TEST_NODE" -p "JSON.stringify({ arguments: process.argv.slice(1), env: process.env })" -- "$@"');
  const offered = { ACCOUNT_LOCAL_HTTP_PORT: "18080", ...extra };
  const allowed = Object.entries(offered).filter(([name]) => spec.envAllowlist.includes(name));
  const result = spawnSync(spec.command[0], spec.command.slice(1), {
    cwd: path.join(root, spec.cwd),
    encoding: "utf8",
    env: {
      PATH: `${bin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`,
      TEST_NODE: process.execPath,
      DEVFN_INSTANCE_ID: instance,
      DEVFN_PROFILE: profile,
      ...spec.env,
      ...Object.fromEntries(allowed)
    }
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

/** Checks that the settings of an account service fit the pages and account hosts of one copy. */
function assertCopySettings(settings, { selected = products, regions = ["insouth"] } = {}) {
  const origins = settings.ACCOUNT_CORS_ORIGINS.split(",");
  assert.equal(origins.length, selected.length);
  const records = JSON.parse(settings.ACCOUNT_REGIONS_JSON);
  assert.equal(records.length, selected.length * regions.length);
  for (const product of selected) {
    const origin = origins.find((item) => new RegExp(`^http://local\\.${product}-o-[0-9a-f]{20}\\.localhost:18080$`).test(item));
    assert.ok(origin, `${product} page must be an allowed origin`);
    const domain = new URL(origin).hostname.slice("local".length);
    for (const region of regions) {
      const host = `account-${region}-local${domain}`;
      assert.deepEqual(records.find((record) => record.hosts.includes(host)), {
        regionId: region,
        authority: `http://${host}:18080`,
        hosts: [host],
        domain,
        cookie: { domain }
      });
    }
  }
  assert.equal(settings.ACCOUNT_AUTHORITY, records[0].authority);
  assert.equal(settings.ACCOUNT_COOKIE_DOMAIN, records[0].domain);
  assert.match(settings.ACCOUNT_AUTHORITY, /account-insouth-local\.nucleum-o-/);
  assert.equal(settings.AUTHFN_COOKIE_PREFIX, "nucleus_local");
  assert.equal(settings.AUTHFN_COOKIE_SECURE, "false");
}

test("local-node gives the account service the addresses of its copy", (t) => {
  const started = startedEnvironment(t, "account-insouth", "local-node");
  assert.deepEqual(started.arguments, ["run", "dev:local"]);
  assertCopySettings(started.env);
});

test("local-memory gives the account harness the addresses of its copy", (t) => {
  const started = startedEnvironment(t, "account-memory-insouth", "local-memory");
  assert.ok(started.arguments.includes("src/testing/serve-memory.ts"));
  assertCopySettings(started.env);
  assert.equal(started.env.ACCOUNT_MEMORY_AUTHORITY, started.env.ACCOUNT_AUTHORITY);
});

test("worktree-local-node allows only the Nucleum page of its copy", (t) => {
  const started = startedEnvironment(t, "worktree-account", "worktree-local-node", { POSTGRES_PASSWORD: "test-password" });
  assertCopySettings(started.env, { selected: ["nucleum"] });
  assert.equal(started.env.POSTGRES_PASSWORD, undefined);
});

for (const profile of ["local-multi", "all"]) {
  test(`${profile} gives every regional Worker the addresses of its copy`, async () => {
    const { workerAddressArguments } = await import("../../services/account/scripts/worker-addresses.mjs");
    for (const region of ["insouth", "useast", "euwest"]) {
      const spec = manifest.processes[`account-worker-${region}`];
      assert.ok(spec.envAllowlist.includes("ACCOUNT_LOCAL_HTTP_PORT"));
      const args = workerAddressArguments({ DEVFN_INSTANCE_ID: instance, DEVFN_PROFILE: profile, ACCOUNT_LOCAL_HTTP_PORT: "18080" });
      assert.deepEqual(args.filter((_, index) => index % 2 === 0), Array(args.length / 2).fill("--var"));
      const settings = Object.fromEntries(args.filter((_, index) => index % 2 === 1).map((value) => {
        const separator = value.indexOf(":");
        return [value.slice(0, separator), value.slice(separator + 1)];
      }));
      assertCopySettings(settings, { regions: ["insouth", "useast", "euwest"] });
    }
    assert.deepEqual(workerAddressArguments({}), [], "outside Devroll the Workers keep their configured hosts");
  });
}

for (const profile of ["local-node", "local-memory", "local-multi", "all"]) {
  test(`${profile} gives the debug sink the page origins of its copy`, async () => {
    const { debugSinkOrigins, localDebugSinkOrigins } = await import("../devroll-debug-sink.mjs");
    const { accountSettings } = await import("../devroll-addresses.mjs");
    const env = { DEVFN_INSTANCE_ID: instance, DEVFN_PROFILE: profile, ACCOUNT_LOCAL_HTTP_PORT: "18080" };
    assert.ok(manifest.processes["debug-sink"].envAllowlist.includes("ACCOUNT_LOCAL_HTTP_PORT"));
    assert.equal(debugSinkOrigins(env), accountSettings(env).ACCOUNT_CORS_ORIGINS);
    assert.equal(debugSinkOrigins({ DEBUG_SINK_LOCAL_HTTPS_PORT: "18443" }), localDebugSinkOrigins("18443"));
  });
}

test("the addresses differ between copies and follow the proxy port", async () => {
  const { accountSettings } = await import("../devroll-addresses.mjs");
  const settings = (id, port) => accountSettings({ DEVFN_INSTANCE_ID: id, DEVFN_PROFILE: "local-node", ACCOUNT_LOCAL_HTTP_PORT: port });
  assert.notEqual(settings(instance, "18080").ACCOUNT_AUTHORITY, settings("000000000002", "18080").ACCOUNT_AUTHORITY);
  assert.equal(new URL(settings(instance, "80").ACCOUNT_AUTHORITY).port, "");
  assert.throws(() => settings(instance, "65536"), /ACCOUNT_LOCAL_HTTP_PORT/);
});

for (const held of [false, true]) {
  test(`Postgres ${held ? "refuses a folder another runtime uses" : "starts on a free folder"}`, (t) => {
    const folder = temporaryFolder(t);
    writeCommand(folder, "flock", held ? "exit 1" : "exit 0");
    writeCommand(folder, "docker-entrypoint.sh", 'echo "started $*"');
    fs.writeFileSync(path.join(folder, ".in-use"), "000000000002\n");
    const result = spawnSync("sh", [path.join(root, "services/account/scripts/devroll-postgres.sh"), "postgres"], {
      encoding: "utf8",
      env: { PATH: `${folder}${path.delimiter}${process.env.PATH}`, PGDATA: path.join(folder, "pgdata"), NUCLEUM_LOCAL_INSTANCE: instance }
    });
    assert.equal(result.stdout.trim(), held ? "" : "started postgres");
    assert.equal(result.status, held ? 1 : 0, result.stderr);
    if (held) assert.match(result.stderr, /another runtime of this checkout/i);
    assert.equal(fs.readFileSync(path.join(folder, ".in-use"), "utf8").trim(), held ? "000000000002" : instance);
  });
}

for (const { name, owner, locked, refused } of [
  { name: "a folder no runtime has used", refused: false },
  { name: "a folder another stopped runtime used", owner: "000000000002", locked: false, refused: false },
  { name: "a folder this runtime already holds", owner: instance, locked: true, refused: false },
  { name: "a folder another running runtime holds", owner: "000000000002", locked: true, refused: true }
]) {
  test(`the start ${refused ? "refuses" : "accepts"} ${name}`, (t) => {
    assert.deepEqual(manifest.services["local-postgres"].dependsOn, ["worktree-postgres-folder"]);
    const { command, cwd } = manifest.processes["worktree-postgres-folder"];
    const bin = temporaryFolder(t);
    const folder = temporaryFolder(t);
    writeCommand(bin, "docker", `exit ${locked ? 75 : 0}`);
    if (owner) fs.writeFileSync(path.join(folder, ".in-use"), `${owner}\n`);
    const result = spawnSync(process.execPath, [...command.slice(1), folder], {
      cwd: path.join(root, cwd),
      encoding: "utf8",
      env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, DEVFN_INSTANCE_ID: instance }
    });
    assert.equal(result.status, refused ? 1 : 0, result.stderr);
    if (refused) assert.match(result.stderr, /Another runtime of this checkout.*devroll dev runtimes`.*devroll down --runtime/);
  });
}

test("the Compose file starts Postgres through the folder check and keeps the data folder", () => {
  const compose = fs.readFileSync(path.join(root, "compose.local.yaml"), "utf8");
  assert.match(compose, /entrypoint: \["sh", "\/usr\/local\/bin\/devroll-postgres\.sh"\]/);
  assert.match(compose, /\.\/services\/account\/scripts\/devroll-postgres\.sh:\/usr\/local\/bin\/devroll-postgres\.sh:ro/);
  assert.match(compose, /\.\/\.local-postgres:\/var\/lib\/postgresql\/data$/m);
  assert.match(compose, /PGDATA: \/var\/lib\/postgresql\/data\/pgdata$/m);
});

test("a dev server does not serve the files of the local Postgres folder", async (t) => {
  const folder = fs.realpathSync(temporaryFolder(t));
  fs.mkdirSync(path.join(folder, ".local-postgres/pgdata"), { recursive: true });
  fs.writeFileSync(path.join(folder, ".local-postgres/pgdata/16384"), "local data");
  fs.writeFileSync(path.join(folder, "page.txt"), "page");
  const { createServer } = await import("vite");
  const { devServerFsDeny } = await import("../dev-server-fs.mjs");
  const server = await createServer({
    root: folder,
    configFile: false,
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: "127.0.0.1", port: 0, ws: false, watch: null, fs: { allow: [folder], deny: devServerFsDeny } }
  });
  t.after(() => server.close());
  await server.listen();
  const { port } = server.httpServer.address();
  const status = async (file) => (await fetch(`http://127.0.0.1:${port}/@fs${folder}/${file}`)).status;
  assert.equal(await status("page.txt"), 200);
  assert.equal(await status(".local-postgres/pgdata/16384"), 403);
});
