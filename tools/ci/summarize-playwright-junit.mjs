#!/usr/bin/env node
/**
 * Merge Playwright junit files from sharded runs into one Markdown summary: counts per app and the specs that fail
 * most. Usage: node tools/ci/summarize-playwright-junit.mjs <dir> [--top=10] [--shards=nucleum:3,pointron:3,memotron:2]
 * It reads every `junit-<product>-<shard>.xml` below <dir> and prints Markdown to stdout (it never fails the job).
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** The apps the weekly run covers, in report order. */
export const products = ["nucleum", "pointron", "memotron"];

function decode(value) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function attribute(attributes, name) {
  const match = new RegExp(String.raw`(?:^|\s)${name}="([^"]*)"`).exec(attributes);
  return match ? decode(match[1]) : "";
}

/** Parse one Playwright junit document into test cases: { file, title, status }. */
export function parseJunit(xml) {
  const cases = [];
  xml = xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "").replace(/<system-(?:out|err)>[\s\S]*?<\/system-(?:out|err)>/g, "");
  const pattern = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  let match;
  while ((match = pattern.exec(xml)) !== null) {
    const body = match[2] ?? "";
    let status = "passed";
    if (/<(?:failure|error)\b/.test(body)) status = "failed";
    else if (/<skipped\b/.test(body)) status = "skipped";
    cases.push({
      file: attribute(match[1], "classname"),
      title: attribute(match[1], "name"),
      status
    });
  }
  return cases;
}

function findJunitFiles(dir) {
  return findFiles(dir, /^junit-.*\.xml$/);
}

/** The app a `junit-<product>-<shard>.xml` or `report-<product>-<shard>.json` file belongs to. */
export function productOfFile(fileName) {
  const match = /^(?:junit|report)-(nucleum|pointron|memotron)-/.exec(path.basename(fileName));
  return match ? match[1] : "unknown";
}

function findFiles(dir, pattern) {
  const files = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (pattern.test(entry.name)) files.push(full);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return files.sort((a, b) => a.localeCompare(b));
}

/** Run-level errors (for example the global timeout) from a Playwright JSON report. */
export function parseRunErrors(json) {
  try {
    const report = JSON.parse(json);
    return (report.errors ?? []).map((error) => String(error.message ?? error).split("\n")[0]);
  } catch {
    return ["unreadable run report"];
  }
}

/** The longest backtick run cmark-gfm reads as a code span delimiter. */
const maxFence = 80;

/** A code span around text, padded when it starts or ends with a backtick or space (unless it is only spaces). */
function codeSpan(text, fenceLength) {
  const fence = "`".repeat(fenceLength);
  const pad = /^[` ]|[` ]$/.test(text) && !/^ +$/.test(text) ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * One line of Markdown that renders as the literal text. Text without inline Markdown characters stays as it is;
 * other text becomes an inline code span whose backtick fence length doesn't occur inside, so no escape, emphasis,
 * HTML or autolink applies. Table cells also escape pipes, which GFM splits on before reading code spans. Text that
 * would need a fence longer than cmark-gfm accepts is split instead: each backtick run is written as escaped
 * backticks and each stretch between runs becomes its own single-backtick code span.
 */
function literal(value, { table = false } = {}) {
  const text = value.replace(/\r\n?|\n/g, " ");
  if (!/[\\`*_[\]<>|~&]/.test(text)) return text;
  const body = table ? text.replaceAll("|", String.raw`\|`) : text;
  const runLengths = new Set();
  for (const [run] of body.matchAll(/`+/g)) runLengths.add(run.length);
  let fenceLength = 1;
  while (runLengths.has(fenceLength)) fenceLength += 1;
  if (fenceLength <= maxFence) return codeSpan(body, fenceLength);
  return body
    .split(/(`+)/)
    .filter((part) => part !== "")
    .map((part) => (part.startsWith("`") ? String.raw`\``.repeat(part.length) : codeSpan(part, 1)))
    .join("");
}

/** Render the ranked failing spec files without changing the test order. */
function renderFailingFiles(failed, top) {
  const byFile = new Map();
  for (const record of failed) {
    const key = `${record.product} ${record.file}`;
    byFile.set(key, (byFile.get(key) ?? 0) + 1);
  }
  const rankedFiles = [...byFile.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, top);
  const lines = [`## Top failing spec files (${rankedFiles.length} of ${byFile.size})`, ""];
  if (rankedFiles.length === 0) return [...lines, "No failing specs.", ""];

  lines.push("| App | Spec file | Failed tests |", "| --- | --- | ---: |");
  for (const [key, count] of rankedFiles) {
    const [product, ...rest] = key.split(" ");
    lines.push(`| ${product} | ${literal(rest.join(" "), { table: true })} | ${count} |`);
  }
  return [...lines, ""];
}

/** Build the Markdown summary from { product, file, title, status } records. */
export function renderSummary(records, { shardsByProduct = {}, runErrors = [], missingShards = [], top = 10 } = {}) {
  const lines = ["# Weekly full Playwright run", ""];
  const total = { passed: 0, failed: 0, skipped: 0 };
  lines.push("| App | Shards with results | Passed | Failed | Skipped |", "| --- | ---: | ---: | ---: | ---: |");
  for (const product of [...products, ...(records.some((r) => r.product === "unknown") ? ["unknown"] : [])]) {
    const mine = records.filter((record) => record.product === product);
    const count = (status) => mine.filter((record) => record.status === status).length;
    const shards = shardsByProduct[product] ?? 0;
    total.passed += count("passed");
    total.failed += count("failed");
    total.skipped += count("skipped");
    lines.push(
      `| ${product} | ${shards}${shards === 0 ? " (no results)" : ""} | ${count("passed")} | ${count("failed")} | ${count("skipped")} |`
    );
  }
  lines.push(`| **all** | | ${total.passed} | ${total.failed} | ${total.skipped} |`, "");

  if (missingShards.length > 0) {
    lines.push("## Shards with no JUnit results", "");
    for (const entry of missingShards) lines.push(`- ${entry.product} shard ${entry.shard}`);
    lines.push("");
  }

  if (runErrors.length > 0) {
    lines.push("## Shards ended early or with run errors (their skipped counts include unfinished tests)", "");
    for (const entry of runErrors) lines.push(`- ${entry.product} shard ${entry.shard}: ${literal(entry.message)}`);
    lines.push("");
  }

  const failed = records.filter((record) => record.status === "failed");
  lines.push(...renderFailingFiles(failed, top));

  lines.push(`## Failing tests (first ${Math.min(top * 3, failed.length)} of ${failed.length})`, "");
  for (const record of failed.slice(0, top * 3)) {
    lines.push(`- ${record.product}: ${literal(record.file)} › ${literal(record.title)}`);
  }
  if (failed.length === 0) lines.push("None.");
  lines.push("");
  return lines.join("\n");
}

/** The shard number of a `junit-<product>-<shard>.xml` or `report-<product>-<shard>.json` file, or "?". */
export function shardOfFile(fileName) {
  return /-(\d+)\.(?:xml|json)$/.exec(path.basename(fileName))?.[1] ?? "?";
}

const maxShards = 64;

/** Parse `--shards`: a count for every app (`2`) or per app (`nucleum:3,pointron:3,memotron:2`). Counts run from 1 to 64. Bad input throws. */
export function parseShards(value) {
  const inRange = (text) => /^\d{1,3}$/.test(text) && Number(text) >= 1 && Number(text) <= maxShards;
  if (inRange(value)) return Number(value);
  const result = {};
  for (const entry of value.split(",")) {
    const [name, count, ...extra] = entry.split(":");
    if (!products.includes(name) || extra.length > 0 || !inRange(count ?? "")) {
      throw new Error(`bad --shards entry "${entry}" (use 2 or nucleum:3,pointron:3,memotron:2)`);
    }
    result[name] = Number(count);
  }
  return result;
}

/** Summarize every junit file below `dir` (plus the matching JSON run reports) as Markdown. */
export function summarizeDirectory(dir, top = 10, expectedShards = 2) {
  const expected = (product) => (typeof expectedShards === "number" ? expectedShards : (expectedShards[product] ?? 2));
  const records = [];
  const shardsByProduct = {};
  const junitFiles = findJunitFiles(dir);
  for (const file of junitFiles) {
    const product = productOfFile(file);
    shardsByProduct[product] = (shardsByProduct[product] ?? 0) + 1;
    for (const testCase of parseJunit(fs.readFileSync(file, "utf8"))) {
      records.push({ product, ...testCase });
    }
  }
  const seen = new Set(junitFiles.map((file) => `${productOfFile(file)}-${shardOfFile(file)}`));
  const missingShards = [];
  for (const product of products) {
    for (let shard = 1; shard <= expected(product); shard += 1) {
      if (!seen.has(`${product}-${shard}`)) missingShards.push({ product, shard });
    }
  }
  const runErrors = [];
  for (const file of findFiles(dir, /^report-.*\.json$/)) {
    const shard = shardOfFile(file);
    for (const message of parseRunErrors(fs.readFileSync(file, "utf8"))) {
      runErrors.push({ product: productOfFile(file), shard, message });
    }
  }
  return renderSummary(records, { shardsByProduct, runErrors, missingShards, top });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: summarize-playwright-junit.mjs <dir> [--top=10] [--shards=nucleum:3,pointron:3,memotron:2]");
    process.exit(2);
  }
  const shardsArg = process.argv.find((arg) => arg.startsWith("--shards="));
  let shards;
  try {
    shards = parseShards(shardsArg ? shardsArg.slice("--shards=".length) : "2");
  } catch (error) {
    console.error(`summarize-playwright-junit: ${error.message}`);
    process.exit(2);
  }
  const topArg = process.argv.find((arg) => arg.startsWith("--top="));
  const top = topArg ? Number(topArg.slice("--top=".length)) : 10;
  process.stdout.write(`${summarizeDirectory(dir, Number.isInteger(top) && top > 0 ? top : 10, shards)}\n`);
}
