import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import aliasUtilsCjs from "../alias-utils.cjs";
import * as aliasUtilsMjs from "../alias-utils.mjs";
import {
  checkClientTypes,
  formatReport,
  readCheckerResult
} from "./client-types.mjs";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const clientRoot = path.join(repoRoot, "client");
const clientConfig = path.join(clientRoot, "tsconfig.json");

function readClientConfig() {
  const { config, error } = ts.readConfigFile(clientConfig, ts.sys.readFile);
  assert.equal(error, undefined);
  return ts.parseJsonConfigFileContent(
    config,
    ts.sys,
    clientRoot,
    undefined,
    clientConfig,
    undefined,
    [
      {
        extension: ".svelte",
        isMixedContent: true,
        scriptKind: ts.ScriptKind.Deferred
      }
    ]
  );
}

function makeWorkspace(context, files) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "client-types-"));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(workspace, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return workspace;
}

test("configure-hosts.ts type-checks without crashing TypeScript", () => {
  const { options } = readClientConfig();
  const file = path.join(clientRoot, "composition/configure-hosts.ts");
  const program = ts.createProgram([file], options);
  const messages = program
    .getSemanticDiagnostics(program.getSourceFile(file))
    .map(({ messageText }) =>
      ts.flattenDiagnosticMessageText(messageText, " ")
    );
  assert.deepEqual(
    messages.filter((message) => message.includes("@nucleum/static")),
    []
  );
});

test("the client config covers Svelte and test files", () => {
  const files = readClientConfig().fileNames.map((file) =>
    path.relative(clientRoot, file).split(path.sep).join("/")
  );
  for (const file of [
    "composition/configure-hosts.ts",
    "composition/ComponentResolver.svelte",
    "composition/ComponentResolver.test.ts",
    "ui/elements/button/text-button-bundle.test.mjs"
  ]) {
    assert.ok(files.includes(file), `${file} is not checked`);
  }
});

test("the client config covers every kind of source file in client/", () => {
  const checked = new Set(readClientConfig().fileNames);
  const extensions = "ts tsx mts cts js jsx mjs cjs svelte".split(" ");
  const sources = ts.sys.readDirectory(
    clientRoot,
    extensions.map((extension) => `.${extension}`),
    ["**/node_modules"],
    ["**/*"]
  );
  assert.ok(sources.length > 0);
  assert.deepEqual(
    sources.filter((file) => !checked.has(file)),
    []
  );
});

for (const [twin, { buildTsconfigPaths, loadAliasMap }] of [
  ["alias-utils.mjs", aliasUtilsMjs],
  ["alias-utils.cjs", aliasUtilsCjs]
]) {
  for (const name of ["client/tsconfig.json", "tsconfig.json"]) {
    test(`the alias sync leaves the paths of ${name} unchanged with ${twin}`, () => {
      const file = path.join(repoRoot, name);
      const { config } = ts.readConfigFile(file, ts.sys.readFile);
      assert.equal(
        JSON.stringify(
          buildTsconfigPaths(loadAliasMap(), path.dirname(file)),
          null,
          2
        ),
        JSON.stringify(config.compilerOptions.paths, null, 2)
      );
    });
  }
}

test("type errors in Svelte and test files are counted per folder", (context) => {
  const { config } = ts.readConfigFile(clientConfig, ts.sys.readFile);
  const workspace = makeWorkspace(context, {
    "tsconfig.json": JSON.stringify({
      extends: clientConfig,
      compilerOptions: { types: [], paths: {} },
      include: config.include
    }),
    "alpha/Broken.svelte":
      '<script lang="ts">\n  export const total: number = "one";\n</script>\n',
    "beta/broken.test.ts": 'export const total: number = "two";\n',
    "gamma/broken.test.mjs":
      '/** @type {number} */\nexport const total = "three";\n',
    "beta/fine.ts": "export const total: number = 3;\n"
  });
  const result = checkClientTypes({ workspace });
  assert.deepEqual(result.folders, { alpha: 1, beta: 1, gamma: 1 });
  const report = formatReport(result);
  assert.match(report, /client types: 3 errors, 0 warnings in \d+ files/);
  assert.match(report, /alpha\/Broken\.svelte:2:\d+ .*not assignable/);
  assert.match(report, /beta\/broken\.test\.ts:1:\d+ .*not assignable/);
  assert.match(report, /gamma\/broken\.test\.mjs:2:\d+ .*not assignable/);
});

const clientSvelteConfig = `export { default } from ${JSON.stringify(
  pathToFileURL(path.join(clientRoot, "svelte.config.mjs")).href
)};\n`;

test("script and style syntax errors are counted with the other errors", (context) => {
  const workspace = makeWorkspace(context, {
    "svelte.config.mjs": clientSvelteConfig,
    "tsconfig.json": JSON.stringify({
      extends: clientConfig,
      compilerOptions: { types: [], paths: {} },
      include: ["**/*.svelte", "**/*.ts"]
    }),
    "alpha/Script.svelte":
      '<script lang="ts">\n  const total: number = ;\n</script>\n',
    "beta/Style.svelte":
      '<p>example</p>\n<style lang="scss">\n  p { color: ; }\n</style>\n',
    "gamma/broken.ts": 'export const total: number = "three";\n'
  });
  const { errors, folders } = checkClientTypes({ workspace });
  assert.deepEqual(Object.keys(folders).sort(), ["alpha", "beta", "gamma"]);
  assert.equal(folders.gamma, 1);
  assert.deepEqual(
    errors
      .filter(({ source }) => source?.startsWith("svelte("))
      .map(({ filename, source }) => `${filename} ${source}`)
      .sort(),
    ["alpha/Script.svelte svelte(script)", "beta/Style.svelte svelte(style)"]
  );
});

test("warnings are counted and are no failure", (context) => {
  const workspace = makeWorkspace(context, {
    "tsconfig.json": JSON.stringify({
      extends: clientConfig,
      compilerOptions: { types: [], paths: {} },
      include: ["**/*.svelte"]
    }),
    "alpha/Image.svelte": '<img src="example.png" />\n'
  });
  const { errors, warnings } = checkClientTypes({ workspace });
  assert.deepEqual(errors, []);
  assert.equal(warnings, 1);
});

test("a Sass deprecation warning does not stop the report", (context) => {
  const workspace = makeWorkspace(context, {
    "svelte.config.mjs": clientSvelteConfig,
    "tsconfig.json": JSON.stringify({
      extends: clientConfig,
      compilerOptions: { types: [], paths: {} },
      include: ["**/*.svelte"]
    }),
    "alpha/Style.svelte":
      '<p>example</p>\n<style lang="scss">\n  p { color: darken(red, 5%); }\n</style>\n'
  });
  const { errors, stderr } = checkClientTypes({ workspace });
  assert.match(stderr, /deprecat/i);
  assert.deepEqual(errors, []);
});

test("a crash beside a reported syntax error is still a failure", (context) => {
  const workspace = makeWorkspace(context, {
    "svelte.config.mjs": clientSvelteConfig,
    "tsconfig.json": JSON.stringify({
      extends: clientConfig,
      compilerOptions: {
        baseUrl: ".",
        types: [],
        paths: { crash: ["./lib/index.ts"] }
      },
      include: ["**/*.svelte"]
    }),
    "lib/index.d.ts": "export declare const value: number;\n",
    "alpha/Crash.svelte":
      '<script lang="ts">\n  import { value } from "crash";\n  console.log(value);\n</script>\n',
    "beta/Script.svelte":
      '<script lang="ts">\n  const total: number = ;\n</script>\n'
  });
  assert.throws(
    () => checkClientTypes({ workspace }),
    /totals may be incomplete \(exit code 1\): .*Debug Failure/s
  );
});

test("a preprocessing exception without an error record is a failure", () => {
  assert.throws(
    () =>
      readCheckerResult({
        stdout:
          "1 COMPLETED 1 FILES 0 ERRORS 1 WARNINGS 1 FILES_WITH_PROBLEMS\n",
        stderr: "",
        loggedErrors: [{ preprocessing: true, text: "Error: example" }],
        status: 0
      }),
    /totals may be incomplete \(exit code 0\): Error: example/
  );
});

test("Windows paths are reported with forward slashes", () => {
  const record = JSON.stringify({
    type: "ERROR",
    filename: "alpha\\nested\\file.ts",
    start: { line: 0, character: 0 },
    message: "example"
  });
  const result = readCheckerResult({
    stdout: `1 ${record}\n1 COMPLETED 1 FILES 1 ERRORS 0 WARNINGS 1 FILES_WITH_PROBLEMS\n`,
    stderr: "",
    status: 1
  });
  assert.deepEqual(result.folders, { alpha: 1 });
  assert.match(formatReport(result), /^alpha\/nested\/file\.ts:1:1 example$/m);
});

test("a Svelte file that crashes TypeScript is a failure, not zero errors", (context) => {
  const workspace = makeWorkspace(context, {
    "tsconfig.json": JSON.stringify({
      extends: clientConfig,
      compilerOptions: {
        baseUrl: ".",
        types: [],
        paths: { crash: ["./lib/index.ts"] }
      },
      include: ["**/*.svelte"]
    }),
    "lib/index.d.ts": "export declare const value: number;\n",
    "alpha/Crash.svelte":
      '<script lang="ts">\n  import { value } from "crash";\n  console.log(value);\n</script>\n'
  });
  assert.throws(
    () => checkClientTypes({ workspace }),
    /totals may be incomplete \(exit code 0\): .*Debug Failure/s
  );
});

test("all output of a checker that exits right after writing is read", (context) => {
  const count = 20000;
  const workspace = makeWorkspace(context, {
    "checker.mjs": `
      const record = JSON.stringify({
        type: "ERROR",
        filename: "alpha/file.ts",
        start: { line: 0, character: 0 },
        message: "example ".repeat(40)
      });
      for (let index = 0; index < ${count}; index += 1) {
        process.stdout.write("1 " + record + "\\n");
      }
      process.stdout.write("1 COMPLETED 5 FILES ${count} ERRORS 0 WARNINGS 1 FILES_WITH_PROBLEMS\\n");
      process.exit(1);
    `
  });
  const result = checkClientTypes({
    workspace,
    checker: path.join(workspace, "checker.mjs")
  });
  assert.deepEqual(result.folders, { alpha: count });
});

test("a checker that hangs is stopped and is a failure", (context) => {
  const workspace = makeWorkspace(context, {
    "checker.mjs":
      'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'
  });
  assert.throws(
    () =>
      checkClientTypes({
        workspace,
        checker: path.join(workspace, "checker.mjs"),
        timeout: 2000
      }),
    /did not finish \(signal SIGKILL\): .*ETIMEDOUT/
  );
});

test("no temporary files are left when an output file cannot be opened", (context) => {
  const folder = makeWorkspace(context, {});
  const { TMPDIR } = process.env;
  context.after(() => {
    if (TMPDIR === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = TMPDIR;
  });
  process.env.TMPDIR = folder;
  const { openSync } = fs;
  const opened = [];
  context.mock.method(fs, "openSync", (file, ...args) => {
    if (String(file).endsWith("logged-errors")) throw new Error("no access");
    const descriptor = openSync(file, ...args);
    opened.push(descriptor);
    return descriptor;
  });
  assert.throws(
    () => checkClientTypes({ workspace: folder, checker: "unused" }),
    /no access/
  );
  assert.equal(opened.length, 2);
  for (const descriptor of opened) {
    assert.throws(() => fs.fstatSync(descriptor), { code: "EBADF" });
  }
  assert.deepEqual(fs.readdirSync(folder), []);
});

test("folders named like built-in object properties are counted", () => {
  const names = ["constructor", "__proto__", "toString"];
  const records = names.map(
    (name) =>
      `1 ${JSON.stringify({ type: "ERROR", filename: `${name}/file.ts` })}`
  );
  const { folders } = readCheckerResult({
    stdout: [
      ...records,
      "1 COMPLETED 3 FILES 3 ERRORS 0 WARNINGS 3 FILES_WITH_PROBLEMS"
    ].join("\n"),
    stderr: "",
    status: 1
  });
  assert.deepEqual(
    Object.entries(folders),
    names.map((name) => [name, 1])
  );
});

const errorRecord = JSON.stringify({
  type: "ERROR",
  filename: "alpha/file.ts",
  start: { line: 0, character: 0 },
  message: "example"
});

for (const [name, source, expected] of [
  [
    "throws",
    'throw new Error("Debug Failure.");',
    /did not finish \(exit code 1\): .*Debug Failure\./s
  ],
  [
    "logs a failure and exits 0",
    'console.error("svelte-check failed");',
    /did not finish \(exit code 0\): svelte-check failed/
  ],
  [
    "reports a FAILURE record",
    `console.log('1 FAILURE "Debug Failure."'); process.exitCode = 1;`,
    /did not finish \(exit code 1\): FAILURE "Debug Failure\."/
  ],
  [
    "stops after some errors",
    `console.log(${JSON.stringify(`1 ${errorRecord}`)}); process.exitCode = 1;`,
    /did not finish \(exit code 1\)/
  ],
  [
    "exits non-zero after a clean total",
    'console.log("1 COMPLETED 5 FILES 0 ERRORS 0 WARNINGS 0 FILES_WITH_PROBLEMS"); process.exitCode = 1;',
    /inconsistent result \(exit code 1\)/
  ],
  [
    "loses error records",
    'console.log("1 COMPLETED 5 FILES 2 ERRORS 0 WARNINGS 1 FILES_WITH_PROBLEMS"); process.exitCode = 1;',
    /0 error records, 2 errors/
  ],
  [
    "loses warning records",
    'console.log("1 COMPLETED 5 FILES 0 ERRORS 2 WARNINGS 1 FILES_WITH_PROBLEMS");',
    /0 warning records, 2 warnings/
  ],
  [
    "checks no files",
    'console.log("1 COMPLETED 0 FILES 0 ERRORS 0 WARNINGS 0 FILES_WITH_PROBLEMS");',
    /checked no files/
  ]
]) {
  test(`a checker that ${name} is a failure, not zero errors`, (context) => {
    const workspace = makeWorkspace(context, { "checker.mjs": source });
    assert.throws(
      () =>
        checkClientTypes({
          workspace,
          checker: path.join(workspace, "checker.mjs")
        }),
      expected
    );
  });
}
