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
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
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

function main() {
  const { input, out } = parseArgs(process.argv.slice(2));
  if (!out) {
    throw new Error(
      "Pass --out <dir> or set REAL_DATA_OUT_DIR (keep it outside the repo)"
    );
  }
  const source = input ?? newestCacheFile();
  const raw = readFileSync(source);
  const text = source.endsWith(".gz")
    ? gunzipSync(raw).toString("utf8")
    : raw.toString("utf8");
  const partitions = JSON.parse(text) as MemotronPartitions;

  const { payload, summary } = buildMemotronImport(partitions);

  mkdirSync(out, { recursive: true, mode: 0o700 });
  chmodSync(out, 0o700);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const importFile = path.join(out, `memotron-import-${stamp}.json`);
  const summaryFile = path.join(out, `memotron-import-${stamp}.summary.json`);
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
