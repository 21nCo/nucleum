import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Repository settings. The scanner below is shared verbatim across 21n app
 * repositories; only this object differs between them.
 */
export const config = {
  name: "Nucleum",
  kit: "@21n/ui (client/ui)",
  kitDirs: ["client/ui/"],
  roots: ["client/", "apps/", "extensions/"],
  baseRef: "refs/remotes/origin/dev"
};

const sourceFile = /\.(?:svelte|tsx?)$/;
const ignoredPath =
  /(?:^|\/)(?:node_modules|dist|build|\.svelte-kit|coverage|generated|__generated__|vendor|tests?|__tests__|e2e|fixtures|__fixtures__)\/|\.(?:test|spec|stories|d|gen|generated)\.[^/]+$/;
const controlTags = new Set(["button", "input", "select", "textarea"]);
const labelledTags = new Set([
  "iframe",
  "frame",
  "object",
  "embed",
  "abbr",
  "dfn",
  "link",
  "style"
]);
const exemptMarker = /ui-kit-exempt:\s*(?!-->|\*\/)\S/;

/** Human-readable explanation for each rule. */
export const rules = {
  "raw-control":
    "raw form control; use the kit's Button, Input, Select or Textarea",
  "title-tooltip": "native title= tooltip; use the kit's tooltip",
  "arbitrary-text-size": "arbitrary text-[..] size; use a type scale token",
  "arbitrary-z-index": "arbitrary z-[..] value; use the kit's layering tokens",
  "hand-rolled-overlay":
    "hand-rolled portal or overlay; use the kit's dialog, popover or overlay"
};

/** Returns true when a repository path is in scope for the check. */
export function inScope(file) {
  return (
    sourceFile.test(file) &&
    !ignoredPath.test(file) &&
    config.roots.some((root) => file.startsWith(root)) &&
    !config.kitDirs.some((dir) => file.startsWith(dir))
  );
}

/** Replaces every non-newline character so offsets and line numbers survive. */
function blank(text) {
  return text.replace(/[^\r\n]/g, " ");
}

/** Hides Svelte script, style and comment blocks, leaving markup only. */
function markupOnly(text) {
  return text.replace(
    /<!--[\s\S]*?-->|<(script|style)(?=[\s>])[^>]*>[\s\S]*?<\/\1\s*>/g,
    blank
  );
}

/** Returns the end offset of a tag that starts at `start`, honoring quotes and braces. */
function tagEnd(text, start) {
  let quote = "";
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'" || (depth > 0 && char === "`")) {
      quote = char;
    } else if (char === "{") {
      depth++;
    } else if (char === "}") {
      depth = Math.max(0, depth - 1);
    } else if (char === ">" && depth === 0) {
      return i;
    }
  }
  return text.length;
}

/** Hides quoted values and braced expressions so only attribute names remain. */
function attributeNames(attributes) {
  let out = "";
  let quote = "";
  let depth = 0;
  for (const char of attributes) {
    if (quote) {
      if (char === quote) quote = "";
      out += char === "\n" ? "\n" : " ";
    } else if (depth > 0) {
      if (char === "{") depth++;
      if (char === "}") depth--;
      out += char === "\n" ? "\n" : " ";
    } else if (char === '"' || char === "'") {
      quote = char;
      out += " ";
    } else if (char === "{") {
      depth++;
      out += " ";
    } else {
      out += char;
    }
  }
  return out;
}

/** Finds raw controls and title attributes on plain elements in Svelte markup. */
function markupViolations(markup, at) {
  const found = [];
  for (const match of markup.matchAll(/<([a-z][a-z0-9-]*)(?=[\s/>])/g)) {
    const name = match[1];
    const start = match.index + match[0].length;
    const end = tagEnd(markup, start);
    if (controlTags.has(name))
      found.push(at("raw-control", match.index, `<${name}>`));
    const names = attributeNames(markup.slice(start, end));
    const title = /(?:^|\s)title\s*=/.exec(names);
    if (title && !labelledTags.has(name))
      found.push(at("title-tooltip", start + title.index, `<${name} title=>`));
  }
  return found;
}

/** Finds class tokens, DOM calls and portals anywhere in the file text. */
function textViolations(text, at) {
  const patterns = [
    [
      "arbitrary-text-size",
      /(?<![\w-])text-\[(?:length:|\d|\.\d|calc\(|clamp\(|min\(|max\()[^\]\s]*\]/g
    ],
    ["arbitrary-z-index", /(?<![\w-])-?z-\[[^\]\s]+\]/g],
    [
      "raw-control",
      /createElement\(\s*["'`](?:button|input|select|textarea)["'`]/g
    ],
    ["title-tooltip", /setAttribute\(\s*["'`]title["'`]/g],
    [
      "hand-rolled-overlay",
      /document\.body\.(?:append|appendChild|prepend|insertBefore)\(|target:\s*document\.body\b|\buse:portal\b/g
    ],
    [
      "hand-rolled-overlay",
      /(?<![\w-])fixed\s(?:[^"'`\n]*\s)?inset-0(?![\w-])|(?<![\w-])inset-0\s(?:[^"'`\n]*\s)?fixed(?![\w-])/g
    ]
  ];
  const found = [];
  for (const [rule, pattern] of patterns) {
    for (const match of text.matchAll(pattern))
      found.push(at(rule, match.index, match[0]));
  }
  return found;
}

/**
 * Scans one file's text. Returns violations and the count of escaped ones.
 * A violation is escaped when its line, or the line above it, carries
 * `ui-kit-exempt: <reason>`.
 */
export function scanSource(file, text) {
  const lines = text.split("\n");
  const starts = [0];
  for (const line of lines)
    starts.push(starts[starts.length - 1] + line.length + 1);
  const lineOf = (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
  const at = (rule, offset, match) => ({
    rule,
    line: lineOf(offset),
    match: match.trim()
  });
  const candidates = [
    ...(file.endsWith(".svelte") ? markupViolations(markupOnly(text), at) : []),
    ...textViolations(text, at)
  ];
  const exempt = (line) =>
    exemptMarker.test(lines[line - 1] ?? "") ||
    exemptMarker.test(lines[line - 2] ?? "");
  const violations = [];
  let escapes = 0;
  for (const violation of candidates) {
    if (exempt(violation.line)) escapes++;
    else violations.push(violation);
  }
  violations.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
  return { violations, escapes };
}

/** Runs git in `cwd` and returns stdout. */
function gitIn(cwd) {
  return (...args) =>
    execFileSync("git", ["--literal-pathspecs", ...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024
    });
}

/** Resolves the comparison commit: an explicit ref, else the merge base with the default branch. */
function resolveBase(git, base) {
  if (!base) {
    const refs = git(
      "for-each-ref",
      "--format=%(refname)",
      config.baseRef
    ).split("\n");
    base = refs.includes(config.baseRef)
      ? git("merge-base", config.baseRef, "HEAD").trim()
      : "HEAD";
  }
  return git(
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${base}^{commit}`
  ).trim();
}

/** Returns the current-file line ranges a diff adds, as [start, length] pairs. */
function addedRanges(git, revision, pathspecs) {
  if (!pathspecs.length) return [[1, Infinity]];
  const diff = git(
    "diff",
    "--unified=0",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--find-renames",
    revision,
    "--",
    ...pathspecs
  );
  return [...diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)].map(
    ([, start, length = "1"]) => [Number(start), Number(length)]
  );
}

/**
 * Compares each changed file with the base and reports violations a change
 * adds. Per file and rule, only the count above the base counts as new, so
 * moving or editing an existing violation does not fail the check.
 */
export function checkNewViolations(cwd, base) {
  const git = gitIn(cwd);
  const revision = resolveBase(git, base);
  const entries = git(
    "diff",
    "--name-status",
    "-z",
    "--find-renames",
    "--diff-filter=ACMRT",
    revision,
    "--"
  ).split("\0");
  const changes = new Map();
  for (let i = 0; entries[i];) {
    const status = entries[i++];
    const first = entries[i++];
    const file = /^[RC]/.test(status) ? entries[i++] : first;
    changes.set(file, {
      oldFile: status === "A" || status.startsWith("C") ? undefined : first,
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
  const added = [];
  for (const [file, { oldFile, pathspecs }] of changes) {
    if (!inScope(file)) continue;
    const absolute = path.join(cwd, file);
    if (!lstatSync(absolute, { throwIfNoEntry: false })?.isFile()) continue;
    const after = scanSource(file, readFileSync(absolute, "utf8")).violations;
    if (!after.length) continue;
    const before =
      oldFile && inScope(oldFile)
        ? scanSource(oldFile, git("show", `${revision}:${oldFile}`)).violations
        : [];
    const ranges = addedRanges(git, revision, pathspecs);
    const onAddedLine = ({ line }) =>
      ranges.some(
        ([start, length]) =>
          length > 0 && line >= start && line < start + length
      );
    for (const rule of Object.keys(rules)) {
      const current = after.filter((violation) => violation.rule === rule);
      const excess =
        current.length -
        before.filter((violation) => violation.rule === rule).length;
      if (excess <= 0) continue;
      const ordered = [
        ...current.filter(onAddedLine),
        ...current.filter((v) => !onAddedLine(v))
      ];
      added.push(
        ...ordered.slice(0, excess).map((violation) => ({ file, ...violation }))
      );
    }
  }
  return added.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** Scans every tracked in-scope file and summarizes existing violations and escapes. */
export function reportAll(cwd) {
  const git = gitIn(cwd);
  const files = git("ls-files", "-z")
    .split("\0")
    .filter((file) => file && inScope(file));
  const byFile = [];
  let escapes = 0;
  const byRule = Object.fromEntries(
    Object.keys(rules).map((rule) => [rule, 0])
  );
  for (const file of files) {
    const absolute = path.join(cwd, file);
    if (!lstatSync(absolute, { throwIfNoEntry: false })?.isFile()) continue;
    const result = scanSource(file, readFileSync(absolute, "utf8"));
    escapes += result.escapes;
    for (const violation of result.violations) byRule[violation.rule]++;
    if (result.violations.length)
      byFile.push({ file, violations: result.violations });
  }
  const total = Object.values(byRule).reduce((sum, count) => sum + count, 0);
  return {
    repo: config.name,
    kit: config.kit,
    filesScanned: files.length,
    total,
    escapes,
    byRule,
    byFile
  };
}

/** Renders a report as Markdown grouped by top-level folder, then file. */
export function reportMarkdown(report) {
  const lines = [
    `# UI kit component report: ${report.repo}`,
    "",
    `Kit: ${report.kit}. Files scanned: ${report.filesScanned}. Existing violations: ${report.total}. Inline escapes (\`ui-kit-exempt:\`): ${report.escapes}.`,
    "",
    "| Rule | Count |",
    "| --- | --- |",
    ...Object.entries(report.byRule).map(
      ([rule, count]) => `| ${rule} | ${count} |`
    ),
    ""
  ];
  const groups = new Map();
  for (const entry of report.byFile) {
    const group = entry.file.split("/").slice(0, 2).join("/");
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(entry);
  }
  for (const [group, entries] of [...groups].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    const count = entries.reduce(
      (sum, entry) => sum + entry.violations.length,
      0
    );
    lines.push(`## ${group} (${count})`, "");
    for (const { file, violations } of entries) {
      lines.push(
        `- \`${file}\`: ${violations.map(({ line, rule }) => `${line} ${rule}`).join(", ")}`
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

const usage =
  "Usage: node ui-kit-components.mjs [--base <ref>] | --report [--json]";

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  if (args[0] === "--report") {
    if (args.length > 2 || (args[1] && args[1] !== "--json"))
      throw new Error(usage);
    const report = reportAll(process.cwd());
    console.log(
      args[1] ? JSON.stringify(report, null, 2) : reportMarkdown(report)
    );
  } else {
    if (args.length && (args[0] !== "--base" || !args[1] || args.length !== 2))
      throw new Error(usage);
    const violations = checkNewViolations(
      process.cwd(),
      args[1] ?? process.env.UI_KIT_BASE
    );
    if (violations.length) {
      console.error(
        [
          `New UI controls or styling outside ${config.kit}:`,
          ...violations.map(
            ({ file, line, rule, match }) =>
              `${file}:${line}: ${rule}: ${match} (${rules[rule]})`
          ),
          "",
          "Use the kit's components. For a genuine exception, add `ui-kit-exempt: <reason>` on the line or the line above."
        ].join("\n")
      );
      process.exitCode = 1;
    } else {
      console.log(
        `No new raw controls, title tooltips, arbitrary sizes or hand-rolled overlays outside ${config.kit}.`
      );
    }
  }
}
