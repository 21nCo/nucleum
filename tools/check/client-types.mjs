#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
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
/** Far above a normal run, so that only a checker that hangs is stopped. */
const TIME_LIMIT_MS = 20 * 60 * 1000;
/**
 * Runs inside the checker and copies each `console.error` call to file descriptor 3, one JSON
 * record per call. svelte-check logs every exception it catches that way, while warnings such
 * as those of Sass reach stderr by other routes. It logs a preprocessing exception in two
 * calls, a fixed heading and then the exception, which become one record.
 */
const RECORD_LOGGED_ERRORS = `data:text/javascript,${encodeURIComponent(`
  import { writeSync } from "node:fs";
  import { format } from "node:util";
  const log = console.error;
  let preprocessing = false;
  console.error = (...args) => {
    log(...args);
    const text = format(...args);
    if (!preprocessing && text === "Preprocessing failed") {
      preprocessing = true;
      return;
    }
    writeSync(3, JSON.stringify({ preprocessing, text }) + "\\n");
    preprocessing = false;
  };
`)}`;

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

/** Names the top-level folder of a normalized path relative to the workspace. */
function topLevelFolder(filename) {
  const [first, ...rest] = filename.split("/");
  if (first === "..") return "(outside client)";
  return rest.length === 0 ? "(client root)" : first;
}

/**
 * Throws when svelte-check logged an exception that its error records do not show. After a
 * crash in a diagnostic plugin it completes without that plugin's errors. A preprocessing
 * exception in a script or style is different: svelte-check also reports it as an error.
 */
function assertLoggedErrorsAreReported(loggedErrors, errors, ending) {
  const preprocessing = loggedErrors.filter((entry) => entry.preprocessing);
  const reported = errors.filter(({ source }) =>
    ["svelte(script)", "svelte(style)"].includes(source)
  );
  const omitted = loggedErrors.filter((entry) => !entry.preprocessing);
  if (preprocessing.length !== reported.length) omitted.push(...preprocessing);
  if (omitted.length === 0) return;
  const details = omitted.map(({ text }) => text).join("\n");
  throw new Error(
    `svelte-check logged a problem, so its totals may be incomplete (${ending}): ${details}`
  );
}

/**
 * Reads svelte-check's `machine-verbose` output. Throws unless the run completed, every
 * exception it logged is among its errors, and its records, totals and exit code agree.
 */
export function readCheckerResult({
  stdout,
  stderr,
  loggedErrors = [],
  status,
  signal,
  error
}) {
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
  const diagnostics = records
    .filter((record) => record.startsWith("{"))
    .map((record) => JSON.parse(record));
  const warningRecords = diagnostics.filter(({ type }) => type === "WARNING");
  const errors = diagnostics
    .filter(({ type }) => type === "ERROR")
    .map((record) => ({
      ...record,
      filename: record.filename.replaceAll("\\", "/")
    }));
  assertLoggedErrorsAreReported(loggedErrors, errors, ending);
  if (files === 0) throw new Error("svelte-check checked no files");
  if (
    errors.length !== errorCount ||
    warningRecords.length !== warnings ||
    status !== (errorCount > 0 ? 1 : 0)
  ) {
    throw new Error(
      `svelte-check gave an inconsistent result (${ending}): ${errors.length} error records, ${errorCount} errors in its total, ${warningRecords.length} warning records, ${warnings} warnings in its total`
    );
  }
  const folders = new Map();
  for (const { filename } of errors) {
    const folder = topLevelFolder(filename);
    folders.set(folder, (folders.get(folder) ?? 0) + 1);
  }
  return {
    files,
    warnings,
    errors,
    folders: Object.fromEntries(folders),
    stderr
  };
}

/**
 * Runs a Node command with its output in files. svelte-check calls `process.exit` right after
 * its last write, which drops whatever a pipe has not taken yet. A command that is still
 * running at the time limit is killed, and the result then holds a timeout error.
 */
function runToFiles(args, timeout) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "client-types-run-"));
  const files = ["stdout", "stderr", "logged-errors"].map((name) =>
    path.join(folder, name)
  );
  const descriptors = [];
  try {
    for (const file of files) descriptors.push(fs.openSync(file, "w"));
    const child = spawnSync(process.execPath, args, {
      cwd: REPO_ROOT,
      stdio: ["ignore", ...descriptors],
      timeout,
      killSignal: "SIGKILL"
    });
    const [stdout, stderr, logged] = files.map((file) =>
      fs.readFileSync(file, "utf8")
    );
    const loggedErrors = logged
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    return { ...child, stdout, stderr, loggedErrors };
  } finally {
    descriptors.forEach((descriptor) => fs.closeSync(descriptor));
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/** Type-checks a workspace, by default all of `client/`, and returns its errors. */
export function checkClientTypes({
  workspace = path.join(REPO_ROOT, "client"),
  checker = resolveSvelteCheck(),
  timeout = TIME_LIMIT_MS
} = {}) {
  const args = [
    `--max-old-space-size=${HEAP_LIMIT_MB}`,
    "--import",
    RECORD_LOGGED_ERRORS,
    checker,
    "--workspace",
    workspace,
    "--tsconfig",
    path.join(workspace, "tsconfig.json"),
    "--output",
    "machine-verbose"
  ];
  return readCheckerResult(runToFiles(args, timeout));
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
