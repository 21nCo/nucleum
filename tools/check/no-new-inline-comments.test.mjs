import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  checkInlineComments,
  commentSpans
} from "./no-new-inline-comments.mjs";

test("reports line and block comments in script source", () => {
  const source = "// first\nconst value = 1; /* second\nline */\n";
  assert.deepEqual(commentSpans("example.ts", source), [
    [1, 1],
    [2, 3]
  ]);
});

test("reports ordinary comments using a JSDoc opener", () => {
  assert.deepEqual(
    commentSpans("example.ts", "const total = 1; /** trailing */"),
    [[1, 1]]
  );
});

test("uses Git line numbering after a Unicode line separator", () => {
  const source = 'const text = "\u2028";\nconst value = 1; // comment\n';
  assert.deepEqual(commentSpans("example.ts", source), [[2, 2]]);
});

test("allows JSDoc, shebangs and supported directives", () => {
  const source = [
    "#!/usr/bin/env node",
    '/// <reference types="node" />',
    "// @ts-expect-error",
    "// @ts-ignore",
    "// @ts-nocheck",
    "// eslint-disable-next-line example",
    "/* eslint-disable example */",
    "// prettier-ignore",
    "// svelte-ignore example",
    "/* istanbul ignore next */",
    "/* c8 ignore next */",
    "/* v8 ignore next */",
    "/* @vite-ignore */",
    '/* webpackChunkName: "fixture" */',
    "// ui-kit-exempt: native file picker",
    "/* ui-kit-exempt: browser extension page */",
    "/** Example. */",
    "const value = 1;"
  ].join("\n");
  assert.deepEqual(commentSpans("example.ts", source), []);
});

test("retains the parser context of strings, templates, regex and JSX text", () => {
  const source = [
    'const url = "https://example.test";',
    'const value = "// text /* text */";',
    "const template = `// text ${value} /* text */`;",
    String.raw`const regex = /[//]/;`,
    "const jsx = <div>https://example.test /* text */</div>;",
    "const nested = `plain ${value /* actual comment */}`;"
  ].join("\n");
  assert.deepEqual(commentSpans("example.tsx", source), [[6, 6]]);
});

test("only checks actual Svelte scripts and preserves both script offsets", () => {
  const source = [
    '<script module lang="ts">',
    "// module",
    "</script>",
    "<!-- <script> // markup </script> -->",
    '<script lang="ts">',
    "const value: number = 1; // instance",
    "</script>",
    "<div>{value}</div>"
  ].join("\n");
  assert.deepEqual(commentSpans("example.svelte", source), [
    [2, 2],
    [6, 6]
  ]);
  assert.deepEqual(commentSpans("example.svelte", `\uFEFF${source}`), [
    [2, 2],
    [6, 6]
  ]);
});

test("checks additions against a Git base and ignores removed or existing comments", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "nucleum-inline-comments-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd });
  const write = (file, contents) =>
    writeFileSync(path.join(cwd, file), contents);
  git("init", "--quiet");
  git("config", "user.email", "fixture@example.test");
  git("config", "user.name", "Fixture");
  git("config", "commit.gpgsign", "false");
  write("touched.ts", "// existing\nconst value = 1;\n// removed\n");
  write("original.ts", "// existing in renamed file\n");
  const separator = "\n\n\n\n\n\n";
  write(
    "legacy.ts",
    `const start = 1;${separator}const legacy = 1; // retained\n`
  );
  write("removed.ts", "// moved to another file\nconst old = 1;\n");
  write("destination.ts", "const destination = true;\n");
  write(
    "invalid.svelte",
    '<script lang="ts">\nlet isDisableClipper = true;\nlet isDisableClipper = false; // inherited\n</script>\n'
  );
  git("add", ".");
  git("commit", "--quiet", "-m", "Base");
  write("touched.ts", "// existing\nconst value = 2; // added\n");
  write(
    "invalid.svelte",
    '<script lang="ts">\nlet isDisableClipper = true; // inherited\n</script>\n'
  );
  write(
    "legacy.ts",
    `const start = 1; // retained${separator}const legacy = 2; // retained\n`
  );
  rmSync(path.join(cwd, "removed.ts"));
  write(
    "destination.ts",
    "const destination = true;\n// moved to another file\nconst old = 1;\n"
  );
  renameSync(path.join(cwd, "original.ts"), path.join(cwd, "renamed.ts"));
  git("add", "-A");
  write("new.test.ts", "const next = 1; /* added */\n");
  mkdirSync(path.join(cwd, "dist"));
  write("dist/sample.js", "// generated output\n");
  assert.deepEqual(checkInlineComments(cwd, "HEAD").sort(), [
    "legacy.ts:1: inline comment (use JSDoc or remove it)",
    "new.test.ts:1: inline comment (use JSDoc or remove it)",
    "touched.ts:2: inline comment (use JSDoc or remove it)"
  ]);
  git("update-ref", "refs/remotes/origin/dev/experiment", "HEAD");
  git("add", "-A");
  git("commit", "--quiet", "-m", "Record existing comments");
  assert.deepEqual(checkInlineComments(cwd), []);
});

test("reports a component exemption without a reason", () => {
  assert.deepEqual(
    commentSpans(
      "example.ts",
      "// ui-kit-exempt:\n/* ui-kit-exempt: */\nconst value = 1;"
    ),
    [
      [1, 1],
      [2, 2]
    ]
  );
});
