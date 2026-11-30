#!/usr/bin/env node
/**
 * Merge Playwright junit files from sharded runs into one Markdown summary: counts per app and the specs that fail
 * most. Usage: node tools/ci/summarize-playwright-junit.mjs <dir> [--top=10]
 * It reads every `junit-<product>-<shard>.xml` below <dir> and prints Markdown to stdout (it never fails the job).
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const products = ["nucleum", "pointron", "memotron"];

function decode(value) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function attribute(attributes, name) {
  const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes);
  return match ? decode(match[1]) : "";
}

/** Parse one Playwright junit document into test cases: { file, title, status }. */
export function parseJunit(xml) {
  const cases = [];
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
  const files = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/^junit-.*\.xml$/.test(entry.name)) files.push(full);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return files.sort();
}

export function productOfFile(fileName) {
  const match = /^junit-(nucleum|pointron|memotron)-/.exec(path.basename(fileName));
  return match ? match[1] : "unknown";
}

function escapeCell(value) {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/** Build the Markdown summary from { product, file, title, status } records. */
export function renderSummary(records, { shardsByProduct = {}, top = 10 } = {}) {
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

  const failed = records.filter((record) => record.status === "failed");
  const byFile = new Map();
  for (const record of failed) {
    const key = `${record.product} ${record.file}`;
    byFile.set(key, (byFile.get(key) ?? 0) + 1);
  }
  const rankedFiles = [...byFile.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, top);
  lines.push(`## Top failing spec files (${rankedFiles.length} of ${byFile.size})`, "");
  if (rankedFiles.length === 0) lines.push("No failing specs.", "");
  else {
    lines.push("| App | Spec file | Failed tests |", "| --- | --- | ---: |");
    for (const [key, count] of rankedFiles) {
      const [product, ...rest] = key.split(" ");
      lines.push(`| ${product} | ${escapeCell(rest.join(" "))} | ${count} |`);
    }
    lines.push("");
  }

  lines.push(`## Failing tests (first ${Math.min(top * 3, failed.length)} of ${failed.length})`, "");
  for (const record of failed.slice(0, top * 3)) {
    lines.push(`- ${record.product}: ${escapeCell(record.file)} › ${escapeCell(record.title)}`);
  }
  if (failed.length === 0) lines.push("None.");
  lines.push("");
  return lines.join("\n");
}

export function summarizeDirectory(dir, top = 10) {
  const records = [];
  const shardsByProduct = {};
  for (const file of findJunitFiles(dir)) {
    const product = productOfFile(file);
    shardsByProduct[product] = (shardsByProduct[product] ?? 0) + 1;
    for (const testCase of parseJunit(fs.readFileSync(file, "utf8"))) {
      records.push({ product, ...testCase });
    }
  }
  return renderSummary(records, { shardsByProduct, top });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: summarize-playwright-junit.mjs <dir> [--top=10]");
    process.exit(2);
  }
  const topArg = process.argv.find((arg) => arg.startsWith("--top="));
  const top = topArg ? Number(topArg.slice("--top=".length)) : 10;
  process.stdout.write(`${summarizeDirectory(dir, Number.isInteger(top) && top > 0 ? top : 10)}\n`);
}
