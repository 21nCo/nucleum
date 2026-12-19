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
  /^(?:\/\/\s*(?:@ts-(?:expect-error|ignore|nocheck)|eslint-disable(?:-next-line|-line)?|prettier-ignore|svelte-ignore)\b(?!-)|\/\/\/\s*<reference(?=\s)|\/\*\s*(?:eslint-disable(?:-next-line|-line)?|(?:istanbul|c8|v8)\s+ignore|@vite-ignore)\b(?!-)|\/\*\s*webpackChunkName:|\/\/\s*ui-kit-exempt:\s*\S|\/\*\s*ui-kit-exempt:\s*(?!\*\/)\S)/;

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
  const jsDocs = new Map();
  let end = 0;
  const scanGap = (start) => {
    scanner.setTextPos(end);
    while (scanner.getTextPos() < start) {
      const kind = scanner.scan();
      if (
        (kind === ts.SyntaxKind.SingleLineCommentTrivia ||
          kind === ts.SyntaxKind.MultiLineCommentTrivia) &&
        jsDocs.get(scanner.getTokenStart()) !== scanner.getTextPos() &&
        !allowedComment.test(scanner.getTokenText())
      ) {
        comments.push({
          start: scanner.getTokenStart(),
          end: scanner.getTextPos(),
          text: scanner.getTokenText()
        });
      }
    }
  };
  const visit = (node) => {
    if (ts.isJSDoc(node)) {
      jsDocs.set(node.getStart(source), node.end);
      return;
    }
    if (node.pos === node.end) return;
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
function commentsWithLines(file, text, historical = false) {
  if (file.endsWith(".svelte")) text = text.replace(/^\uFEFF/, "");
  const positions = [
    0,
    ...Array.from(text.matchAll(/\n/g), ({ index }) => index + 1)
  ];
  const lineNumber = (offset) =>
    ts.computeLineAndCharacterOfPosition(positions, offset).line + 1;
  const toLines = (offset, { start, end, text }) => ({
    from: lineNumber(offset + start),
    to: lineNumber(offset + end - 1),
    text: text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .join("\n")
  });
  if (!file.endsWith(".svelte")) {
    return scriptComments(file, text).map((span) => toLines(0, span));
  }
  const parseScripts = (source) => {
    try {
      const { instance, module } = parse(source, { modern: true, loose: true });
      return [module, instance];
    } catch (error) {
      if (!historical || error.name !== "CompileError") throw error;
      return undefined;
    }
  };
  const scripts =
    parseScripts(text) ?? parseScripts(maskHistoricalScripts(text)) ?? [];
  return scripts
    .filter(Boolean)
    .flatMap(({ content: { start, end } }) =>
      scriptComments("script.ts", text.slice(start, end)).map((span) =>
        toLines(start, span)
      )
    )
    .sort((a, b) => a.from - b.from);
}

/** Preserves script offsets when recovering markup from invalid historical JavaScript. */
function maskHistoricalScripts(text) {
  return text.replace(
    /<!--[\s\S]*?-->|(<script(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)(<\/script\s*>)/g,
    (tag, open, body, close) =>
      open ? open + body.replace(/[^\r\n]/g, " ") + close : tag
  );
}

/** Returns the lines occupied by each disallowed script comment. */
export function commentSpans(file, text) {
  return commentsWithLines(file, text).map(({ from, to }) => [from, to]);
}

/** Finds the first diff line in a comment span. */
function changedLine({ from, to }, ranges) {
  const range = ranges.find(
    ([start, length]) => length > 0 && from < start + length && to >= start
  );
  return range && Math.max(from, range[0]);
}

/** Accounts for each removed comment at most once. */
function matchComments(added, removed) {
  const counts = new Map();
  for (const comment of removed)
    counts.set(comment.text, (counts.get(comment.text) ?? 0) + 1);
  const unmatched = added.filter((comment) => {
    const count = counts.get(comment.text) ?? 0;
    if (count) counts.set(comment.text, count - 1);
    return !count;
  });
  const leftovers = removed.filter((comment) => {
    const count = counts.get(comment.text);
    if (count) counts.set(comment.text, count - 1);
    return count > 0;
  });
  return { unmatched, leftovers };
}

/** Checks tracked changes and new, unignored source files against a Git base. */
export function checkInlineComments(cwd, base) {
  const git = (...args) =>
    execFileSync("git", ["--literal-pathspecs", ...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024
    });
  if (!base) {
    const dev = "refs/remotes/origin/dev";
    const refs = git("for-each-ref", "--format=%(refname)", dev).split("\n");
    base = refs.includes(dev) ? git("merge-base", dev, "HEAD").trim() : "HEAD";
  }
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
    "--diff-filter=ADMRT",
    revision,
    "--"
  ).split("\0");
  const changes = new Map();
  for (let i = 0; paths[i];) {
    const status = paths[i++];
    const first = paths[i++];
    const file = status.startsWith("R") ? paths[i++] : first;
    changes.set(file, {
      oldFile: status === "A" ? undefined : first,
      deleted: status === "D",
      pathspecs: file === first ? [file] : [first, file]
    });
  }
  for (const file of git(
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z"
  ).split("\0")) {
    if (file) changes.set(file, { pathspecs: [] });
  }
  const addedComments = [];
  const removedComments = [];
  for (const [file, { oldFile, deleted, pathspecs }] of changes) {
    if (!sourceFile.test(file) || ignoredPath.test(file)) continue;
    const absolute = path.join(cwd, file);
    const hunks = pathspecs.length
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
          ).matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)
        ].map(([, oldStart, oldLength = "1", newStart, newLength = "1"]) => ({
          old: [Number(oldStart), Number(oldLength)],
          current: [Number(newStart), Number(newLength)]
        }))
      : [{ old: [0, 0], current: [1, Infinity] }];
    if (!hunks.length) continue;
    const before =
      oldFile && sourceFile.test(oldFile) && !ignoredPath.test(oldFile)
        ? commentsWithLines(
            oldFile,
            git("show", `${revision}:${oldFile}`),
            true
          )
        : [];
    const after =
      !deleted && lstatSync(absolute, { throwIfNoEntry: false })?.isFile()
        ? commentsWithLines(file, readFileSync(absolute, "utf8"))
        : [];
    const oldMatched = new Set();
    const newMatched = new Set();
    for (const { old, current } of hunks) {
      const removed = before.filter((comment) => {
        if (oldMatched.has(comment) || !changedLine(comment, [old]))
          return false;
        oldMatched.add(comment);
        return true;
      });
      const added = after.flatMap((comment) => {
        const line = changedLine(comment, [current]);
        if (newMatched.has(comment) || !line) return [];
        newMatched.add(comment);
        return [{ ...comment, file, line }];
      });
      const { unmatched, leftovers } = matchComments(added, removed);
      addedComments.push(...unmatched);
      removedComments.push(...leftovers);
    }
  }
  return matchComments(addedComments, removedComments).unmatched.map(
    ({ file, line }) =>
      `${file}:${line}: inline comment (use JSDoc or remove it)`
  );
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
  const violations = checkInlineComments(
    process.cwd(),
    args[1] ?? process.env.INLINE_COMMENTS_BASE
  );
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
