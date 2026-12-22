import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { buildTextButtonFixtures } from "./tests/text-button-fixture.mjs";

const budget = 5 * 1024;
const optionalModule = /(?:^|\/)(?:icons?[^/]*|[^/]*(?:tooltip|popover|shortcut)[^/]*)(?:\/|$)/i;

/** Walk static imports from the page entry, counting each transferred chunk once. */
function eagerChunks(output) {
  const chunks = output.filter((item) => item.type === "chunk");
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const entries = chunks.filter((chunk) => chunk.isEntry);
  assert.equal(entries.length, 1, "The fixture should have one HTML entry");
  const pending = [...entries];
  const visited = new Set();
  for (const chunk of pending) {
    if (visited.has(chunk)) continue;
    visited.add(chunk);
    for (const imported of chunk.imports) {
      assert.ok(byName.has(imported), `Missing static dependency ${imported}`);
      pending.push(byName.get(imported));
    }
  }
  return [...visited];
}

test("the public text button stays within the eager JavaScript budget", async (t) => {
  const { native, kit } = await buildTextButtonFixtures();
  const kitChunks = eagerChunks(kit);
  const gzipSize = (chunks) => chunks.reduce((total, chunk) => total + gzipSync(chunk.code).length, 0);
  const before = gzipSize(eagerChunks(native));
  const after = gzipSize(kitChunks);
  t.diagnostic(`Eager JavaScript gzip: native ${before} bytes, kit ${after} bytes, delta ${after - before} bytes`);

  const moduleIds = kitChunks.flatMap((chunk) => chunk.moduleIds.map((id) => id.replaceAll("\\", "/")));
  assert.ok(moduleIds.some((id) => id.endsWith("/client/ui/elements/button/TextButton.svelte")),
    "The eager graph must contain the public TextButton component");
  const optionalModules = moduleIds.filter((id) => {
    const modulePath = id.match(/\/(?:client\/ui|node_modules)\/(.*)/)?.[1];
    return modulePath && optionalModule.test(modulePath);
  });
  assert.deepEqual(optionalModules, [], "The eager graph contains optional UI code");
  assert.ok(after - before <= budget, `The kit added more than ${budget} gzip bytes`);
});
