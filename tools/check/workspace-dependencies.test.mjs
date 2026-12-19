import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  checkWorkspaceDependencies,
  isVitestSetupSource
} from "./workspace-dependencies.mjs";

test("recognizes configured Vitest setup sources without granting other files the alias", () => {
  for (const file of [
    "tests/test.setup.ts",
    "tests/client/setup.ts",
    "tests/integration/setup.ts",
    "tests/server/setup.ts"
  ])
    assert.equal(isVitestSetupSource(file), true, file);
  assert.equal(isVitestSetupSource("tools/check/setup.ts"), false);
  assert.equal(isVitestSetupSource("tests/unrelated.setup.ts"), false);
});

/** Creates a repository with two workspaces and a root test dependency. */
function fixture(t) {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), "nucleum-test-deps-"));
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet"], { cwd: workspaceRoot });
  const write = (file, value) =>
    writeFileSync(path.join(workspaceRoot, file), JSON.stringify(value));
  mkdirSync(path.join(workspaceRoot, "tests"));
  mkdirSync(path.join(workspaceRoot, "client"));
  write("package.json", {
    name: "fixture",
    workspaces: ["tests", "client"],
    devDependencies: { "root-tool": "1.0.0", "test-tool": "" }
  });
  write("tests/package.json", {
    name: "test-owner",
    devDependencies: { "test-tool": "1.0.0" }
  });
  write("client/package.json", { name: "client-owner" });
  return { workspaceRoot, baseline: [] };
}

test("checks test packages in the workspace or root and skips internal test edges", (t) => {
  const options = fixture(t);
  const from = "tests/widget.spec.ts";
  const missing = { from: "client/own.test.ts", to: "test-tool/subpath" };
  const result = checkWorkspaceDependencies(
    [{ from, to: "client/client.ts" }],
    [
      { from, to: "test-tool" },
      { from: "server/widget.test.ts", to: "root-tool" },
      { from, to: "node:test" },
      { from: "packages/sdk-common/packed-sdk.test.mjs", to: "@nucleum/sdk" },
      missing
    ],
    options
  );
  assert.deepEqual(result, {
    violations: [
      {
        ...missing,
        reason: "Undeclared external dependency: client-owner -> test-tool"
      }
    ],
    testCatches: 1
  });
});

test("reports stale baseline exclusions and unrecognized test alias imports", (t) => {
  const options = fixture(t);
  const from = "tools/check/example.test.mjs";
  const to = "@tests/nonexistent-tool";
  const result = checkWorkspaceDependencies([], [{ from, to }], {
    ...options,
    baseline: [["tests/removed.spec.ts", "old-package"]]
  });
  assert.equal(result.testCatches, 1);
  assert.match(result.violations[0].reason, /Undeclared external dependency/);
  assert.match(result.violations[1].reason, /Remove this obsolete entry/);
});

test("inherits only the listed file and specifier", (t) => {
  const options = fixture(t);
  const from = "tests/widget.spec.ts";
  const inherited = { from, to: "@example/phantom/subpath" };
  const newImport = { from, to: "@example/phantom/second" };
  const anotherFile = { from: "tests/another.spec.ts", to: inherited.to };
  const result = checkWorkspaceDependencies(
    [],
    [inherited, newImport, anotherFile, anotherFile],
    { ...options, baseline: [[inherited.from, inherited.to]] }
  );
  assert.equal(result.testCatches, 2);
  assert.deepEqual(
    result.violations.map(({ from, to }) => ({ from, to })),
    [newImport, anotherFile]
  );
});
