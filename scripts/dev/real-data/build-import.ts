/**
 * Turns a Memotron cache file (written by the read-only `memotron` CLI) into
 * a JSON file for Settings → Data → Restore. Prints counts only.
 *
 *   npx tsx scripts/dev/real-data/build-import.ts [cache.json.gz] [--out <dir>]
 *
 * Input defaults to the newest *.json.gz in ~/.cache/memotron (or
 * $MEMOTRON_CACHE_DIR). The output dir (--out or $REAL_DATA_OUT_DIR) is
 * required and must sit outside the repo: the files hold private content.
 */
import {
  existsSync,
  mkdirSync,
  realpathSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import {
  buildMemotronImport,
  type MemotronPartitions
} from "./memotron-import";

function parseArgs(argv: string[]) {
  let input: string | undefined;
  let out = process.env.REAL_DATA_OUT_DIR;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--out") out = argv[++index];
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: build-import.ts [cache.json.gz] [--out <dir>]");
      process.exit(0);
    } else input = arg;
  }
  return { input, out };
}

function newestCacheFile() {
  const dir =
    process.env.MEMOTRON_CACHE_DIR ??
    path.join(
      process.env.XDG_CACHE_HOME ?? path.join(homedir(), ".cache"),
      "memotron"
    );
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".json.gz") && !name.startsWith("."))
    .map((name) => path.join(dir, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (!files.length)
    throw new Error(`No *.json.gz cache in ${dir}; run memotron first`);
  return files[0];
}

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../.."
);

/**
 * The real path of `target`: its nearest existing ancestor with symlinks
 * resolved, joined with the parts that do not exist yet.
 */
function realPathOf(target: string) {
  let existing = target;
  const missing: string[] = [];
  while (!existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    missing.unshift(path.basename(existing));
    existing = parent;
  }
  return path.join(realpathSync(existing), ...missing);
}

/** Whether `target` is `root` or lies inside it. */
function isInside(root: string, target: string) {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

/**
 * The output folder as an absolute path, refused when it or the folder a
 * symlink points it to is inside the repo.
 */
function resolveOutDir(out: string) {
  const resolved = path.resolve(out);
  const root = realPathOf(repoRoot);
  if (isInside(repoRoot, resolved) || isInside(root, realPathOf(resolved))) {
    throw new Error(
      `--out must be outside the repo (${repoRoot}): the files hold private content`
    );
  }
  return resolved;
}

/**
 * Creates a missing output folder private to the user. An existing folder
 * keeps its permissions; the files written into it are private.
 */
function ensureOutDir(outDir: string) {
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true, mode: 0o700 });
}

function main() {
  const { input, out } = parseArgs(process.argv.slice(2));
  if (!out) {
    throw new Error(
      "Pass --out <dir> or set REAL_DATA_OUT_DIR (keep it outside the repo)"
    );
  }
  const outDir = resolveOutDir(out);
  const source = input ?? newestCacheFile();
  const raw = readFileSync(source);
  const text = source.endsWith(".gz")
    ? gunzipSync(raw).toString("utf8")
    : raw.toString("utf8");
  const partitions = JSON.parse(text) as MemotronPartitions;

  const { payload, summary } = buildMemotronImport(partitions);

  ensureOutDir(outDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const importFile = path.join(outDir, `memotron-import-${stamp}.json`);
  const summaryFile = path.join(outDir, `memotron-import-${stamp}.summary.json`);
  writeFileSync(importFile, JSON.stringify(payload), { mode: 0o600 });
  const report = {
    cacheFile: path.basename(source),
    cacheModifiedAt: statSync(source).mtime.toISOString(),
    importFile: path.basename(importFile),
    ...summary
  };
  writeFileSync(summaryFile, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
  console.log(`\nImport file: ${importFile}\nSummary:     ${summaryFile}`);
}

main();
