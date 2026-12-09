import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const selector = fileURLToPath(new URL("./release-tarball.mjs", import.meta.url));
const manifest = new URL("../sdk-pointron/pointron/package.json", import.meta.url);

test("bare Pointron tag requires its exact SDK version on the registry", { timeout: 15000 }, async (context) => {
  const { version } = JSON.parse(await readFile(manifest, "utf8"));
  const tag = `pointron-v${version}`;
  const directory = await mkdtemp(join(tmpdir(), "pointron-release-"));
  context.after(() => rm(directory, { recursive: true, force: true }));

  const name = "@pointron/sdk";
  const versions = { "0.0.0": { name, version: "0.0.0" } };
  const requests = [];
  const registry = createServer((request, response) => {
    const path = decodeURIComponent(request.url);
    requests.push(`${request.method} ${path}`);
    if (request.method !== "GET" || path !== `/${name}`) {
      response.writeHead(405).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ name, versions }));
  });
  registry.listen(0, "127.0.0.1");
  await once(registry, "listening");
  context.after(() => registry[Symbol.asyncDispose]());

  const select = (releaseTag) => run(process.execPath, [selector, releaseTag], {
    cwd: directory,
    timeout: 5000,
    env: {
      PATH: process.env.PATH,
      npm_config_registry: `http://127.0.0.1:${registry.address().port}/`,
      npm_config_cache: join(directory, "cache"),
      npm_config_userconfig: join(directory, "user.npmrc"),
      npm_config_globalconfig: join(directory, "global.npmrc"),
      npm_config_update_notifier: "false",
      npm_config_fetch_retries: "0"
    }
  });

  const scoped = await select(`sdk-${tag}`);
  assert.equal(scoped.stdout.trim(), `pointron-sdk-${version}.tgz`);
  assert.deepEqual(requests, []);
  await assert.rejects(select(tag), { stdout: "", stderr: /Publish @pointron\/sdk@/ });
  const missingRequests = requests.splice(0);
  assert.deepEqual([...new Set(missingRequests)], [`GET /${name}`]);

  versions[version] = { name, version };
  const bare = await select(tag);
  assert.equal(bare.stdout.trim(), `pointron-${version}.tgz`);
  assert.deepEqual([...new Set(requests)], [`GET /${name}`]);
});
