import assert from "node:assert/strict";
import test from "node:test";
import { parseJunit, parseRunErrors, productOfFile, renderSummary } from "./summarize-playwright-junit.mjs";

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

test("reports run-level errors such as the global timeout", () => {
  assert.deepEqual(parseRunErrors('{"errors":[{"message":"Timed out waiting 3900s\\nmore"}]}'), ["Timed out waiting 3900s"]);
  const summary = renderSummary([], { runErrors: [{ product: "nucleum", shard: "2", message: "Timed out" }] });
  assert.match(summary, /nucleum shard 2: Timed out/);
});
