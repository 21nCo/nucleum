import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { parseShards, summarizeDirectory, parseJunit, parseRunErrors, productOfFile, renderSummary } from "./summarize-playwright-junit.mjs";

const xml = `<testsuites><testsuite name="a.spec.ts" tests="4">
<testcase name="ok" classname="focus/a.spec.ts" time="1"></testcase>
<testcase name="bad &amp; &lt;odd&gt;" classname="focus/a.spec.ts" time="1"><failure message="x">boom</failure></testcase>
<testcase name="skip" classname="focus/b.spec.ts"><skipped/></testcase>
<testcase name="self closing" classname="focus/b.spec.ts"/>
</testsuite></testsuites>`;

test("parses passed, failed and skipped cases and decodes entities", () => {
  const cases = parseJunit(xml);
  assert.deepEqual(
    cases.map((c) => [c.file, c.title, c.status]),
    [
      ["focus/a.spec.ts", "ok", "passed"],
      ["focus/a.spec.ts", "bad & <odd>", "failed"],
      ["focus/b.spec.ts", "skip", "skipped"],
      ["focus/b.spec.ts", "self closing", "passed"]
    ]
  );
});

test("maps junit file names to products", () => {
  assert.equal(productOfFile("x/junit-memotron-2.xml"), "memotron");
  assert.equal(productOfFile("junit.xml"), "unknown");
});

test("summary counts per app, flags apps with no results and ranks failing files", () => {
  const records = parseJunit(xml).map((c) => ({ product: "nucleum", ...c }));
  const summary = renderSummary(records, { shardsByProduct: { nucleum: 2 } });
  assert.match(summary, /\| nucleum \| 2 \| 2 \| 1 \| 1 \|/);
  assert.match(summary, /\| pointron \| 0 \(no results\) \| 0 \| 0 \| 0 \|/);
  assert.match(summary, /\| nucleum \| focus\/a\.spec\.ts \| 1 \|/);
});

test("ignores markup-like text inside CDATA output", () => {
  const noisy = `<testsuites><testsuite>
<testcase name="a" classname="f.spec.ts"><system-out><![CDATA[rendered <error-banner> </testcase> ok]]></system-out></testcase>
<testcase name="b" classname="f.spec.ts"><failure message="x">boom</failure></testcase>
</testsuite></testsuites>`;
  assert.deepEqual(parseJunit(noisy).map((c) => c.status), ["passed", "failed"]);
});

test("escapes backslashes and pipes in the Markdown summary", () => {
  const summary = renderSummary([
    {
      product: "nucleum",
      file: String.raw`focus\fixtures|review.spec.ts`,
      title: "first line\rsecond line\nthird line",
      status: "failed"
    }
  ]);
  assert.ok(summary.includes(String.raw`| nucleum | focus\\fixtures\|review.spec.ts | 1 |`));
  assert.ok(summary.includes("first line second line third line"));
  assert.ok(summary.includes(String.raw`- nucleum: focus\\fixtures|review.spec.ts › first line`));
});

test("escapes backslashes in list text but not inside code spans", () => {
  const summary = renderSummary(
    [{ product: "nucleum", file: "a.spec.ts", title: String.raw`match \| exactly`, status: "failed" }],
    { runErrors: [{ product: "nucleum", shard: "1", message: String.raw`C:\tmp failed: expected ` + "`" + String.raw`\d+|x` + "`" }] }
  );
  assert.ok(summary.includes(String.raw`- nucleum: a.spec.ts › match \\| exactly`));
  assert.ok(summary.includes(String.raw`- nucleum shard 1: C:\\tmp failed: expected ` + "`" + String.raw`\d+|x` + "`"));
});

test("reports run-level errors such as the global timeout", () => {
  assert.deepEqual(parseRunErrors('{"errors":[{"message":"Timed out waiting 3900s\\nmore"}]}'), ["Timed out waiting 3900s"]);
  const summary = renderSummary([], { runErrors: [{ product: "nucleum", shard: "2", message: "Timed out" }] });
  assert.match(summary, /nucleum shard 2: Timed out/);
});

test("summarizeDirectory attributes run errors and lists missing shards", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "junit-summary-test-"));
  try {
    fs.writeFileSync(path.join(dir, "junit-nucleum-1.xml"), xml);
    fs.writeFileSync(path.join(dir, "report-nucleum-2.json"), '{"errors":[{"message":"Timed out waiting 3900s"}]}');
    assert.equal(productOfFile("x/report-pointron-1.json"), "pointron");
    const summary = summarizeDirectory(dir);
    assert.match(summary, /- nucleum shard 2: Timed out waiting 3900s/);
    assert.match(summary, /- pointron shard 1\n/);
    assert.match(summary, /- nucleum shard 2\n/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parses the shard count per app", () => {
  assert.equal(parseShards("3"), 3);
  assert.deepEqual(parseShards("nucleum:3,memotron:2"), { nucleum: 3, memotron: 2 });
  for (const bad of ["x", "three", "nucleum:1:3", "nucleus:3", "nucleum:0", "99999999999999999999999999", "nucleum:65", "65"]) assert.throws(() => parseShards(bad));
});

test("expects the per-app shard counts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "junit-summary-test-"));
  try {
    const summary = summarizeDirectory(dir, 10, { nucleum: 3, pointron: 3, memotron: 2 });
    assert.match(summary, /- nucleum shard 3\n/);
    assert.doesNotMatch(summary, /- memotron shard 3/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
