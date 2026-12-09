import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);

test("release verification accepts an already published sibling SDK", { timeout: 25000 }, async (context) => {
  const [npm, ...args] = process.argv.slice(2);
  const { name, version } = JSON.parse(await readFile("package.json", "utf8"));
  const cache = await mkdtemp(join(tmpdir(), "nucleum-npm-fixture-"));
  context.after(() => rm(cache, { recursive: true, force: true }));

  const requests = [];
  const registry = createServer((request, response) => {
    const methodAndPath = `${request.method} ${decodeURIComponent(request.url)}`;
    requests.push(methodAndPath);
    if (methodAndPath !== `GET /${name}`) {
      response.writeHead(405).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ name, versions: { [version]: { name, version } } }));
  });
  registry.listen(0, "127.0.0.1");
  await once(registry, "listening");
  context.after(() => registry[Symbol.asyncDispose]());

  const options = {
    timeout: 10000,
    env: {
      PATH: process.env.PATH,
      npm_config_cache: cache,
      npm_config_fetch_retries: "0",
      npm_config_globalconfig: join(cache, "global.npmrc"),
      npm_config_update_notifier: "false",
      npm_config_userconfig: join(cache, "user.npmrc"),
      npm_config_registry: `http://127.0.0.1:${registry.address().port}/`
    }
  };
  await assert.rejects(
    run(npm, args.filter((argument) => argument !== "--force"), options),
    /cannot publish over the previously published versions/i
  );
  await run(npm, args, options);
  assert.deepEqual(requests, [`GET /${name}`]);
});
