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
  excludeDirs: [],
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
const fixedToken = /(?<![\w-])fixed(?![\w-])/;
const insetToken = /(?<![\w-])inset-0(?![\w-])/;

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
    !config.kitDirs.some((dir) => file.startsWith(dir)) &&
    !config.excludeDirs.some((dir) => file.startsWith(dir))
  );
}

/** Replaces every non-newline character so offsets and line numbers survive. */
function blank(text) {
  return text.replace(/[^\r\n]/g, " ");
}

/**
 * Finds comment spans with a left-to-right scan that steps over string
 * literals, so `"image/*"` or `"https://…"` never opens a comment. Single and
 * double quoted strings end at the line end, so an apostrophe in markup text
 * cannot swallow the rest of the file.
 */
function commentSpans(text) {
  const spans = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' || char === "'" || char === "`") {
      let j = i + 1;
      while (
        j < text.length &&
        text[j] !== char &&
        (char === "`" || text[j] !== "\n")
      ) {
        if (text[j] === "\\") j++;
        j++;
      }
      i = j;
    } else if (text.startsWith("<!--", i) || text.startsWith("/*", i)) {
      const close = text[i] === "<" ? "-->" : "*/";
      const end = text.indexOf(close, i + 2);
      const stop = end < 0 ? text.length : end + close.length;
      spans.push([i, stop]);
      i = stop - 1;
    } else if (text.startsWith("//", i) && text[i - 1] !== ":") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? text.length : end;
      spans.push([i, stop]);
      i = stop - 1;
    }
  }
  return spans;
}

/** Hides Svelte script and style blocks, leaving markup only. */
function markupOnly(text) {
  return text.replace(
    /<(script|style)(?=[\s>])[^>]*>[\s\S]*?<\/\1\s*>/g,
    blank
  );
}

/** Hides everything outside Svelte script blocks. */
function scriptsOnly(text) {
  let out = blank(text);
  for (const match of text.matchAll(
    /(<script(?=[\s>])[^>]*>)([\s\S]*?)<\/script\s*>/g
  )) {
    const start = match.index + match[1].length;
    out = out.slice(0, start) + match[2] + out.slice(start + match[2].length);
  }
  return out;
}

/** Returns the offset just past a braced expression that opens at `start`. */
function expressionEnd(text, start) {
  let quote = "";
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'" || char === "`") {
      quote = char;
    } else if (char === "{") {
      depth++;
    } else if (char === "}" && --depth === 0) {
      return i + 1;
    }
  }
  return text.length;
}

/**
 * Reads an opening tag from `start` (just past its name) to its closing `>`.
 * Returns the end offset and the attribute text with quoted values and braced
 * expressions hidden, so only attribute names remain.
 */
function readTag(text, start) {
  const expressions = [];
  let names = "";
  let quote = "";
  let value = false;
  let bare = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quote && char === "{") {
      const end = expressionEnd(text, i);
      names += blank(text.slice(i, end));
      i = end - 1;
    } else if (quote) {
      if (char === quote) quote = "";
      names += char === "\n" ? "\n" : " ";
    } else if (char === '"' || char === "'") {
      quote = char;
      value = false;
      names += " ";
    } else if (char === "{") {
      const end = expressionEnd(text, i);
      if (!value && !bare)
        expressions.push({ text: text.slice(i, end), offset: i - start });
      value = false;
      names += blank(text.slice(i, end));
      i = end - 1;
    } else if (char === ">") {
      return { end: i, names, expressions };
    } else {
      if (/\s/.test(char)) bare = false;
      else if (char === "=" && !bare) value = true;
      else if (value) {
        value = false;
        bare = true;
      }
      names += char;
    }
  }
  return { end: text.length, names, expressions };
}

/** Returns the offset just past a quoted attribute value, skipping braced expressions inside it. */
function quotedEnd(raw, start) {
  for (let i = start + 1; i < raw.length; i++) {
    if (raw[i] === "{") i = expressionEnd(raw, i) - 1;
    else if (raw[i] === raw[start]) return i + 1;
  }
  return raw.length;
}

/** Returns the raw values of the attributes whose names match `name`, with their offsets in `raw`. */
function attributeValues(raw, names, name) {
  const values = [];
  for (const match of names.matchAll(
    new RegExp(`(?:^|\\s)(?:${name})\\s*=`, "g")
  )) {
    let start = match.index + match[0].length;
    while (/\s/.test(raw[start] ?? "")) start++;
    const open = raw[start];
    const end =
      open === "{"
        ? expressionEnd(raw, start)
        : open === '"' || open === "'"
          ? quotedEnd(raw, start)
          : start +
            (/^[^\s>]*?(?=\/?$|\s)|^[^\s>]*/.exec(raw.slice(start))?.[0]
              .length ?? 0);
    values.push({ text: raw.slice(start, end), start });
  }
  return values;
}

/**
 * Walks markup tag by tag. Text inside attribute values and, for Svelte,
 * braced expressions in content is skipped, so `<input>` written as text is
 * not a tag. Returns markup violations and the offsets of every tag.
 */
function scanMarkup(markup, svelte, at) {
  const found = [];
  const tags = [];
  const proseRanges = [];
  let text = 0;
  const endText = (at) => {
    if (svelte && at > text) proseRanges.push([text, at]);
  };
  for (let i = 0; i < markup.length; i++) {
    if (svelte && markup[i] === "{") {
      endText(i);
      i = expressionEnd(markup, i) - 1;
      text = i + 1;
      continue;
    }
    if (markup[i] !== "<") continue;
    const name = /^<([A-Za-z][\w.:-]*)(?=[\s/>])/.exec(
      markup.slice(i, i + 64)
    )?.[1];
    if (!name) continue;
    endText(i);
    const start = i + name.length + 1;
    const { end, names, expressions } = readTag(markup, start);
    const raw = markup.slice(start, end);
    tags.push([i, end]);
    const element =
      name === "svelte:element"
        ? /^(?:["']([a-z][a-z0-9-]*)["']|\{\s*(["'`])([a-z][a-z0-9-]*)\2\s*\}|([a-z][a-z0-9-]*))$/
            .exec(attributeValues(raw, names, "this")[0]?.text.trim() ?? "")
            ?.filter(Boolean)
            .pop()
        : /^[a-z][a-z0-9-]*$/.test(name) && name;
    if (element) {
      const hidden =
        element === "input" &&
        attributeValues(raw, names, "type").some((value) =>
          /^(?:["']hidden["']|\{\s*(["'`])hidden\1\s*\}|hidden)$/i.test(
            value.text.trim()
          )
        );
      if (controlTags.has(element) && !hidden)
        found.push(at("raw-control", i, `<${element}>`));
      const title =
        /(?:^|\s)title\s*=/.exec(names) ??
        expressions
          .map(
            ({ text, offset }) =>
              /^\{\s*title\s*\}$/.test(text) && { index: offset }
          )
          .find(Boolean);
      if (title && !labelledTags.has(element)) {
        found.push(
          at("title-tooltip", start + title.index, `<${element} title=>`)
        );
      }
    }
    const classes = attributeValues(raw, names, "class|className");
    for (const { text, start: offset } of attributeValues(
      raw,
      names,
      proseAttributes
    )) {
      proseRanges.push([start + offset, start + offset + text.length]);
    }
    const directives = [...names.matchAll(/(?<=^|\s)class:([^\s=/>]+)/g)]
      .map((match) => match[1])
      .join(" ");
    const applied = [...classes.map(({ text }) => text), directives].join(" ");
    if (fixedToken.test(applied) && insetToken.test(applied)) {
      found.push(at("hand-rolled-overlay", i, "fixed inset-0"));
    }
    i = end;
    text = end + 1;
  }
  endText(markup.length);
  return { found, tags, proseRanges };
}

const proseAttributes = "title|alt|placeholder|label|aria-[\\w-]+";
const stylePatterns = [
  [
    "arbitrary-text-size",
    /(?<![\w-])text-\[(?:length:|\d|\.\d|calc\(|clamp\(|min\(|max\()[^\]\s]*\]/g
  ],
  ["arbitrary-z-index", /(?<![\w-])-?z-\[[^\]\s]+\]/g]
];

/** Returns the violations that `patterns` match in `text`. */
function matchAll(patterns, text, at) {
  const found = [];
  for (const [rule, pattern] of patterns) {
    for (const match of text.matchAll(pattern))
      found.push(at(rule, match.index, match[0]));
  }
  return found;
}

/**
 * Finds elements inserted into this page's body, with `.` or `?.`. The body of
 * another document, such as `pipWindow.document.body`, is not reported.
 */
function bodyInsertions(text, at) {
  const insertion =
    /document\s*\??\.\s*body\s*\??\.\s*(?:append|appendChild|prepend|insertBefore)\s*(?:\?\.\s*)?\(/g;
  const ownPage = /(?<![\w$])(?<!\.\s*)(?:window\s*\??\.\s*)?$/;
  const found = [];
  for (const { 0: call, index } of text.matchAll(insertion)) {
    const owner = ownPage.exec(text.slice(0, index));
    if (owner)
      found.push(at("hand-rolled-overlay", owner.index, owner[0] + call));
  }
  return found;
}

/**
 * Finds DOM calls that create raw controls, title tooltips or portals in
 * comment-free text, in source order.
 */
function domViolations(text, at) {
  const patterns = [
    [
      "raw-control",
      /(?<![\w$])createElement\(\s*["'`](?:[Bb][Uu][Tt][Tt][Oo][Nn]|[Ii][Nn][Pp][Uu][Tt]|[Ss][Ee][Ll][Ee][Cc][Tt]|[Tt][Ee][Xx][Tt][Aa][Rr][Ee][Aa])["'`]/g
    ],
    ["title-tooltip", /setAttribute\(\s*["'`]title["'`]/g],
    [
      "hand-rolled-overlay",
      /target:\s*(?:window\s*\.\s*)?document\s*\.\s*body\b(?!\s*[.?[])/g
    ],
    ["hand-rolled-overlay", /\buse:portal\b/g]
  ];
  return [...matchAll(patterns, text, at), ...bodyInsertions(text, at)].sort(
    (a, b) => a.offset - b.offset
  );
}

/** Flags script lines that build a `fixed inset-0` class outside markup. */
function scriptOverlays(script, at) {
  const found = [];
  let offset = 0;
  for (const line of script.split("\n")) {
    if (fixedToken.test(line) && insetToken.test(line)) {
      found.push(
        at(
          "hand-rolled-overlay",
          offset + line.search(fixedToken),
          "fixed inset-0"
        )
      );
    }
    offset += line.length + 1;
  }
  return found;
}

/**
 * Scans one file's text. Returns violations and the number of escapes: the
 * valid `ui-kit-exempt: <reason>` comments in the file, used or not, so stale
 * ones stay visible in the report. A comment exempts violations on its own
 * line and the next line and, when either of those lines belongs to a tag,
 * every violation in that tag.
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
    offset,
    line: lineOf(offset),
    match: match.trim()
  });
  const comments = commentSpans(text);
  let code = text;
  const markers = new Set();
  let escapes = 0;
  for (const [start, end] of comments) {
    const marker = exemptMarker.exec(text.slice(start, end));
    if (marker) {
      escapes++;
      markers.add(lineOf(start + marker.index));
    }
    code =
      code.slice(0, start) + blank(code.slice(start, end)) + code.slice(end);
  }
  const svelte = file.endsWith(".svelte");
  const tsx = file.endsWith(".tsx");
  const markupText = svelte ? markupOnly(code) : code;
  const { found, tags, proseRanges } =
    svelte || tsx
      ? scanMarkup(markupText, svelte, at)
      : { found: [], tags: [], proseRanges: [] };
  let script = svelte ? scriptsOnly(code) : code;
  for (const [start, end] of tsx ? tags : []) {
    script =
      script.slice(0, start) +
      blank(script.slice(start, end)) +
      script.slice(end);
  }
  let styled = code;
  for (const [start, end] of proseRanges) {
    const kept = styled
      .slice(start, end)
      .split("")
      .map((char, k) => (markupText[start + k] === " " ? char : blank(char)));
    styled = styled.slice(0, start) + kept.join("") + styled.slice(end);
  }
  const candidates = [
    ...found,
    ...matchAll(stylePatterns, styled, at),
    ...domViolations(code, at),
    ...scriptOverlays(script, at)
  ];
  const violations = [];
  for (const violation of candidates) {
    const tag = tags.find(
      ([start, end]) => violation.offset >= start && violation.offset <= end
    );
    const [from, to] = tag
      ? [lineOf(tag[0]), lineOf(tag[1])]
      : [violation.line, violation.line];
    let marker;
    for (const line of [violation.line - 1, violation.line])
      if (!marker && markers.has(line)) marker = line;
    for (let line = from - 1; line <= to && !marker; line++)
      if (markers.has(line)) marker = line;
    if (!marker)
      violations.push({
        rule: violation.rule,
        line: violation.line,
        match: violation.match
      });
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

/**
 * Resolves the comparison commit: the merge base of `HEAD` with an explicit
 * ref, else with the default branch. Throws when the two share no history, and
 * asks for more history when the checkout is shallow and may be hiding it.
 */
function resolveBase(git, base) {
  if (!base) {
    const refs = git(
      "for-each-ref",
      "--format=%(refname)",
      config.baseRef
    ).split("\n");
    if (!refs.includes(config.baseRef)) return undefined;
    base = config.baseRef;
  }
  const commit = git(
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${base}^{commit}`
  ).trim();
  try {
    return git("merge-base", commit, "HEAD").trim();
  } catch (error) {
    if (error.status !== 1) throw error;
    const shallow =
      git("rev-parse", "--is-shallow-repository").trim() === "true";
    const hint = shallow
      ? " This checkout has shallow history, which may hide the common ancestor: fetch more history (git fetch --unshallow) and run the check again."
      : "";
    throw new Error(
      `Base commit ${commit} has no common ancestor with HEAD; cannot tell which violations this change adds.${hint}`,
      { cause: error }
    );
  }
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
 * Pairs an untracked file with a deleted base file of identical content, the
 * way an unstaged move leaves them. Each deleted file pairs at most once.
 */
function renamedFrom(git, revision, cwd, file, deleted) {
  if (!inScope(file) || !deleted.length) return undefined;
  const hash = git("hash-object", "--", path.join(cwd, file)).trim();
  const index = deleted.findIndex(
    (old) => git("rev-parse", `${revision}:${old}`).trim() === hash
  );
  return index < 0 ? undefined : deleted.splice(index, 1)[0];
}

/**
 * Compares each changed file with the base and reports violations a change
 * adds. Per file and rule, only the count above the base counts as new, so
 * moving or editing an existing violation does not fail the check.
 */
export function checkNewViolations(cwd, base) {
  const git = gitIn(cwd);
  const revision = resolveBase(git, base);
  if (!revision) return undefined;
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
  const deleted = git(
    "diff",
    "--name-only",
    "-z",
    "--diff-filter=D",
    revision,
    "--"
  )
    .split("\0")
    .filter((file) => file && inScope(file));
  for (const file of git(
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z"
  ).split("\0")) {
    if (file)
      changes.set(file, {
        oldFile: renamedFrom(git, revision, cwd, file, deleted),
        pathspecs: []
      });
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
    if (!violations) {
      console.warn(
        `Skipped the UI kit component check: ${config.baseRef} is not available. Fetch it or pass --base <ref>.`
      );
    } else if (violations.length) {
      console.error(
        [
          `New UI controls or styling outside ${config.kit}:`,
          ...violations.map(
            ({ file, line, rule, match }) =>
              `${file}:${line}: ${rule}: ${match} (${rules[rule]})`
          ),
          "",
          "Use the kit's components. For a genuine exception, add a `ui-kit-exempt: <reason>` comment on the line, on the line above, or inside the tag."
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
