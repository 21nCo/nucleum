#!/usr/bin/env node

import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".."
);
const RECORD = /^\d+ (\{.*\}|FAILURE .*|COMPLETED .*)$/;
const COMPLETED = /^COMPLETED (\d+) FILES (\d+) ERRORS (\d+) WARNINGS /;
/** The whole client does not fit in the 2 GB heap that Node defaults to on small machines. */
const HEAP_LIMIT_MB = 4096;

/** Finds the svelte-check that the app workspaces install, since the root has none. */
function resolveSvelteCheck() {
  const appRequire = createRequire(
    path.join(REPO_ROOT, "apps/nucleus/package.json")
  );
  return path.join(
    path.dirname(appRequire.resolve("svelte-check/package.json")),
    "bin/svelte-check"
  );
}

/** Names the top-level folder of a path that svelte-check reports relative to its workspace. */
function topLevelFolder(filename) {
  const [first, ...rest] = filename.split(/[\\/]/);
  if (first === "..") return "(outside client)";
  return rest.length === 0 ? "(client root)" : first;
}

/**
 * Reads svelte-check's `machine-verbose` output. Throws unless the run completed and its
 * records, totals and exit code agree, because svelte-check can fail internally and exit 0.
 */
export function readCheckerResult({ stdout, stderr, status, signal, error }) {
  const records = stdout
    .split(/\r?\n/)
    .map((line) => RECORD.exec(line)?.[1])
    .filter(Boolean);
  const completed = COMPLETED.exec(records.at(-1) ?? "");
  const failure = records.find((record) => record.startsWith("FAILURE "));
  const ending = signal ? `signal ${signal}` : `exit code ${status}`;
  if (error || failure || !completed) {
    const detail = error?.message ?? failure ?? stderr.trim();
    throw new Error(`svelte-check did not finish (${ending}): ${detail}`);
  }
  const [files, errorCount, warnings] = completed.slice(1).map(Number);
  const errors = records
    .filter((record) => record.startsWith("{"))
    .map((record) => JSON.parse(record))
    .filter(({ type }) => type === "ERROR");
  if (files === 0) throw new Error("svelte-check checked no files");
  if (errors.length !== errorCount || status !== (errorCount > 0 ? 1 : 0)) {
    throw new Error(
      `svelte-check gave an inconsistent result (${ending}): ${errors.length} error records, ${errorCount} errors in its total`
    );
  }
  const folders = {};
  for (const { filename } of errors) {
    const folder = topLevelFolder(filename);
    folders[folder] = (folders[folder] ?? 0) + 1;
  }
  return { files, warnings, errors, folders };
}

/** Type-checks a workspace, by default all of `client/`, and returns its errors. */
export function checkClientTypes({
  workspace = path.join(REPO_ROOT, "client"),
  checker = resolveSvelteCheck()
} = {}) {
  const child = spawnSync(
    process.execPath,
    [
      `--max-old-space-size=${HEAP_LIMIT_MB}`,
      checker,
      "--workspace",
      workspace,
      "--tsconfig",
      path.join(workspace, "tsconfig.json"),
      "--output",
      "machine-verbose"
    ],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 1024 * 1024 * 64 }
  );
  return readCheckerResult({
    ...child,
    stdout: child.stdout ?? "",
    stderr: child.stderr ?? ""
  });
}

/** Formats every error, the total, and the count per top-level folder. */
export function formatReport({ files, warnings, errors, folders }) {
  return [
    ...errors.map(
      ({ filename, start, message }) =>
        `${filename}:${start.line + 1}:${start.character + 1} ${message.replace(/\s+/g, " ")}`
    ),
    `client types: ${errors.length} errors, ${warnings} warnings in ${files} files`,
    ...Object.entries(folders)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([folder, count]) => `  ${folder}: ${count}`)
  ].join("\n");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const result = checkClientTypes();
    console.log(formatReport(result));
    process.exitCode = result.errors.length > 0 ? 1 : 0;
  } catch (error) {
    console.error(`client types: ${error.message}`);
    process.exitCode = 2;
  }
}
