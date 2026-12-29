import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("./no-legacy-runtime.mjs", import.meta.url)
);
const sourceFolders = ["client", "shared", "apps", "services"];
const nothingFound = "No legacy web data runtime references found.\n";
const found = "Legacy web data runtime references found.\n";

/**
 * Runs the check with an empty PATH in a new temporary folder that holds the
 * given folders and files, and removes that folder afterwards. Folder links are
 * junctions on Windows, which need no extra rights there.
 */
function runCheck({
  folders = sourceFolders,
  files = {},
  folderLinks = {},
  fileLinks = {}
}) {
  const root = mkdtempSync(path.join(tmpdir(), "no-legacy-runtime-"));
  try {
    for (const folder of folders) mkdirSync(path.join(root, folder));
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), content);
    }
    for (const [link, target] of Object.entries(folderLinks)) {
      symlinkSync(path.join(root, target), path.join(root, link), "junction");
    }
    for (const [link, target] of Object.entries(fileLinks)) {
      symlinkSync(path.join(root, target), path.join(root, link), "file");
    }
    const { status, stdout, stderr } = spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: "" }
    });
    return { status, stdout, stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("passes when no retired name is used", () => {
  assert.deepEqual(
    runCheck({ files: { "client/a.ts": "export const total = 1;\n" } }),
    { status: 0, stdout: nothingFound, stderr: "" }
  );
});

for (const line of [
  'import { Flux } from "@21n/ui/compositions/flux";',
  'import { flux } from "../flux";',
  "const stores = resourceStores;",
  "const value = kv.store;",
  "const record = flux.read(id);"
]) {
  test(`reports the file and line of: ${line}`, () => {
    assert.deepEqual(
      runCheck({ files: { "client/deep/a.ts": `const id = 1;\n${line}\n` } }),
      { status: 1, stdout: `client/deep/a.ts:2:${line}\n`, stderr: found }
    );
  });
}

test("reads every source folder in order and any file ending", () => {
  const files = Object.fromEntries(
    ["services/a", "apps/a.svelte", "shared/a.md", "client/.env.example"].map(
      (file) => [file, "flux.read(id)"]
    )
  );
  assert.deepEqual(runCheck({ files }), {
    status: 1,
    stdout: [
      "client/.env.example:1:[text withheld]",
      "shared/a.md:1:flux.read(id)",
      "apps/a.svelte:1:flux.read(id)",
      "services/a:1:flux.read(id)",
      ""
    ].join("\n"),
    stderr: found
  });
});

test("skips other folders, generated folders and binary files", () => {
  const files = Object.fromEntries(
    [
      "docs/a.ts",
      "client/node_modules/a.ts",
      "apps/one/.svelte-kit/a.ts",
      "apps/one/build/a.ts"
    ].map((file) => [file, "flux.read(id)"])
  );
  files["client/a.bin"] = "flux.read(id)\n\0";
  assert.deepEqual(runCheck({ files }), {
    status: 0,
    stdout: nothingFound,
    stderr: ""
  });
});

for (const name of [
  ".env",
  ".env.local",
  ".env.production.local",
  ".dev.vars",
  ".dev.vars.local",
  ".dev.vars.production.local"
]) {
  test(`does not print a line of the local environment file ${name}`, () => {
    const files = {
      [`services/account/${name}`]: "METRICS_URL=https://influx.example\n"
    };
    assert.deepEqual(runCheck({ files }), {
      status: 0,
      stdout: nothingFound,
      stderr: ""
    });
  });
}

for (const file of [
  "client/.env.fixture.ts",
  "client/.env.fixture.json",
  "client/.env.js",
  "client/.env.ts",
  "client/.env.production",
  "services/account/.dev.vars.ts",
  "services/account/.dev.vars.fixture.mjs",
  "services/.ENV.local",
  "services/.env.example",
  "apps/.npmrc",
  "apps/.yarnrc.yml"
]) {
  test(`reports ${file} without the text of the line`, () => {
    const files = {
      [file]: "ID=1\nMETRICS_URL=https://influx.example/fake-credential\n"
    };
    assert.deepEqual(runCheck({ files }), {
      status: 1,
      stdout: `${file}:2:[text withheld]\n`,
      stderr: found
    });
  });
}

for (const file of [
  "client/artifacts/a.ts",
  "apps/e2e-playwright/tests/artifacts/a.ts"
]) {
  test(`reads the source file ${file}`, () => {
    assert.deepEqual(runCheck({ files: { [file]: "flux.read(id)" } }), {
      status: 1,
      stdout: `${file}:1:flux.read(id)\n`,
      stderr: found
    });
  });
}

test("does not print saved Playwright page content", () => {
  const file = "apps/e2e-playwright/artifacts/run-1/failure.html";
  assert.deepEqual(
    runCheck({ files: { [file]: "<p>flux. example private note</p>\n" } }),
    { status: 0, stdout: nothingFound, stderr: "" }
  );
});

test("does not follow a folder link inside a source folder", () => {
  assert.deepEqual(
    runCheck({
      files: { "docs/a.ts": "flux.read(id)" },
      folderLinks: { "client/linked": "docs" }
    }),
    { status: 0, stdout: nothingFound, stderr: "" }
  );
});

test(
  "does not follow a file link inside a source folder",
  { skip: process.platform === "win32" && "file links need extra rights" },
  () => {
    assert.deepEqual(
      runCheck({
        files: { "docs/a.ts": "flux.read(id)" },
        fileLinks: { "client/linked.ts": "docs/a.ts" }
      }),
      { status: 0, stdout: nothingFound, stderr: "" }
    );
  }
);

for (const linked of sourceFolders) {
  test(`fails when the ${linked} folder is a link`, () => {
    const result = runCheck({
      folders: sourceFolders.filter((folder) => folder !== linked),
      files: { "docs/a.ts": "export const total = 1;\n" },
      folderLinks: { [linked]: "docs" }
    });
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Source folder is a symbolic link/);
  });
}

for (const missing of sourceFolders) {
  test(`fails when the ${missing} folder is missing`, () => {
    const result = runCheck({
      folders: sourceFolders.filter((folder) => folder !== missing)
    });
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /ENOENT/);
  });
}
