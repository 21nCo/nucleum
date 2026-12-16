import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "svelte/compiler";
import ts from "typescript";

const sourceFile = /\.(?:tsx?|[mc]?js|svelte)$/;
const ignoredPath =
  /(?:^|\/)(?:node_modules|dist|build|\.svelte-kit|coverage|__generated__|generated|vendor|vendored)\/|\.(?:gen|generated|min)\.[^/]+$/;
const allowedComment =
  /^(?:\/\*\*|\/\/\s*(?:@ts-(?:expect-error|ignore|nocheck)|eslint-disable(?:-next-line|-line)?|prettier-ignore|svelte-ignore)\b(?!-)|\/\/\/\s*<reference(?=\s)|\/\*\s*(?:eslint-disable(?:-next-line|-line)?|(?:istanbul|c8|v8)\s+ignore|@vite-ignore)\b(?!-)|\/\*\s*webpackChunkName:)/;

/** Scans trivia between parsed tokens so literal contents keep their parser context. */
function scriptComments(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    undefined,
    text
  );
  const comments = [];
  let end = 0;
  const scanGap = (start) => {
    scanner.setTextPos(end);
    while (scanner.getTextPos() < start) {
      const kind = scanner.scan();
      if (
        (kind === ts.SyntaxKind.SingleLineCommentTrivia ||
          kind === ts.SyntaxKind.MultiLineCommentTrivia) &&
        !allowedComment.test(scanner.getTokenText())
      ) {
        comments.push([scanner.getTokenStart(), scanner.getTextPos()]);
      }
    }
  };
  const visit = (node) => {
    if (ts.isJSDoc(node) || node.pos === node.end) return;
    const children = node.getChildren(source);
    if (children.length) {
      children.forEach(visit);
      return;
    }
    scanGap(ts.isJsxText(node) ? node.pos : node.getStart(source));
    end = node.end;
  };
  visit(source);
  scanGap(text.length);
  return comments;
}

/** Returns the lines occupied by each disallowed script comment. */
export function commentSpans(file, text) {
  const positions = ts.computeLineStarts(text);
  const lineNumber = (offset) =>
    ts.computeLineAndCharacterOfPosition(positions, offset).line + 1;
  const toLines = (start, [from, to]) => [
    lineNumber(start + from),
    lineNumber(start + to - 1)
  ];
  if (!file.endsWith(".svelte")) {
    return scriptComments(file, text).map((span) => toLines(0, span));
  }
  const { instance, module } = parse(text, { modern: true, loose: true });
  return [module, instance]
    .filter(Boolean)
    .flatMap(({ content: { start, end } }) =>
      scriptComments("script.ts", text.slice(start, end)).map((span) =>
        toLines(start, span)
      )
    )
    .sort(([a], [b]) => a - b);
}

/** Checks tracked changes and new, unignored source files against a Git base. */
export function checkInlineComments(cwd, base) {
  const git = (...args) =>
    execFileSync("git", ["--literal-pathspecs", ...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024
    });
  base ??= git("merge-base", "origin/dev", "HEAD").trim();
  const revision = git(
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${base}^{commit}`
  ).trim();
  const paths = git(
    "diff",
    "--name-status",
    "-z",
    "--find-renames",
    "--diff-filter=AMRT",
    revision,
    "--"
  ).split("\0");
  const changes = new Map();
  for (let i = 0; paths[i];) {
    const status = paths[i++];
    const first = paths[i++];
    const file = status.startsWith("R") ? paths[i++] : first;
    changes.set(file, file === first ? [file] : [first, file]);
  }
  for (const file of git(
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z"
  ).split("\0")) {
    if (file) changes.set(file, []);
  }
  const violations = [];
  for (const [file, pathspecs] of changes) {
    if (!sourceFile.test(file) || ignoredPath.test(file)) continue;
    const absolute = path.join(cwd, file);
    if (!lstatSync(absolute, { throwIfNoEntry: false })?.isFile()) continue;
    const added = pathspecs.length
      ? [
          ...git(
            "diff",
            "--unified=0",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames",
            revision,
            "--",
            ...pathspecs
          ).matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)
        ].map(([, start, length = "1"]) => [Number(start), Number(length)])
      : [[1, Infinity]];
    if (!added.some(([, length]) => length > 0)) continue;
    for (const [from, to] of commentSpans(
      file,
      readFileSync(absolute, "utf8")
    )) {
      const firstChangedLine = added.find(
        ([start, length]) => length > 0 && from < start + length && to >= start
      );
      if (firstChangedLine) {
        violations.push(
          `${file}:${Math.max(from, firstChangedLine[0])}: inline comment (use JSDoc or remove it)`
        );
      }
    }
  }
  return violations;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  if (args.length && (args[0] !== "--base" || !args[1] || args.length !== 2)) {
    throw new Error(
      "Usage: node tools/check/no-new-inline-comments.mjs [--base <ref>]"
    );
  }
  const violations = checkInlineComments(process.cwd(), args[1]);
  console.log(
    `mistake-checks ${JSON.stringify({
      kind: "mistake-check-result",
      rule: "inline-comments",
      at: new Date().toISOString(),
      runs: 1,
      catches: violations.length,
      falseAlarms: violations.length ? null : 0
    })}`
  );
  if (violations.length) {
    console.error(violations.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("No new inline comments found.");
  }
}
