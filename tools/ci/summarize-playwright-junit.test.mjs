import assert from "node:assert/strict";
import test from "node:test";
import { parseJunit, productOfFile, renderSummary } from "./summarize-playwright-junit.mjs";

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
