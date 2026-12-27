import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  checkNewViolations,
  config,
  inScope,
  reportAll,
  scanSource
} from "./ui-kit-components.mjs";

const app = `${config.roots[0]}x/`;
const kit = config.kitDirs[0];

const violatingFixture = [
  '<script lang="ts">',
  '  const host = document.createElement("button");',
  "  document.body.appendChild(host);",
  "</script>",
  "",
  '<button class="text-[13px] z-[1000]" onclick={() => {}}>Save</button>',
  '<span title="Saved">Saved</span>',
  "<input",
  '  type="text"',
  "  title={label}",
  "/>",
  "<select></select>",
  "<textarea></textarea>",
  '<div class="fixed inset-0 bg-black/40"></div>',
  '<Dialog title="Kit dialogs may take a title" />',
  '<iframe title="Preview" src="/x"></iframe>',
  "<!-- <button>commented out</button> -->",
  ""
].join("\n");

/** Creates a throwaway Git repository with one committed file. */
function repoWith(files) {
  const cwd = mkdtempSync(path.join(tmpdir(), "ui-kit-check-"));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q", "-b", "dev");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  for (const [file, text] of Object.entries(files)) write(cwd, file, text);
  git("add", "-A");
  git("commit", "-qm", "base", "--allow-empty");
  return { cwd, git, base: git("rev-parse", "HEAD").trim() };
}

/** Writes a file, creating its folders. */
function write(cwd, file, text) {
  mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  writeFileSync(path.join(cwd, file), text);
}

test("flags every rule in a deliberately violating fixture", () => {
  const { violations } = scanSource(`${app}Bad.svelte`, violatingFixture);
  assert.deepEqual(
    violations.map(({ line, rule }) => `${line} ${rule}`),
    [
      "2 raw-control",
      "3 hand-rolled-overlay",
      "6 arbitrary-text-size",
      "6 arbitrary-z-index",
      "6 raw-control",
      "7 title-tooltip",
      "8 raw-control",
      "10 title-tooltip",
      "12 raw-control",
      "13 raw-control",
      "14 hand-rolled-overlay"
    ]
  );
});

test("ignores colours, kit components and element names in scripts", () => {
  const source = [
    "<script>",
    '  const kind = "<button>";',
    "</script>",
    '<Button class="text-[var(--accent)] text-[#fff] z-10" title="Save" />',
    "<svelte:head><title>Page</title></svelte:head>",
    ""
  ].join("\n");
  assert.deepEqual(scanSource(`${app}Ok.svelte`, source).violations, []);
});

test("flags raw controls and title tooltips in TSX markup", () => {
  const source = [
    "export const Bad = () => (",
    '  <button title="Save" onClick={() => save(<Thing />)}>Save</button>',
    ");",
    ""
  ].join("\n");
  assert.deepEqual(
    scanSource(`${app}Bad.tsx`, source).violations.map(
      ({ line, rule }) => `${line} ${rule}`
    ),
    ["2 raw-control", "2 title-tooltip"]
  );
});

test("skips element names inside attribute values, expressions and comments", () => {
  const source = [
    '<Button title={"Use <input> for uploads"} label="<select>" />',
    '<p>{"<button>"} {"<textarea>"}</p>',
    '<!-- <div class="z-[1000] fixed inset-0"></div> -->',
    "<script>",
    "  /**",
    '   * document.createElement("input") and text-[13px]',
    "   */",
    "  // document.body.appendChild(node)",
    "  pipWindow.document.body.append(player);",
    "</script>",
    ""
  ].join("\n");
  assert.deepEqual(scanSource(`${app}Text.svelte`, source).violations, []);
});

test("reads attributes past quoted braces and finds overlays across lines", () => {
  const source = [
    "<span",
    '  data-label={"}"}',
    '  title="Help"',
    ">x</span>",
    '<div class={cn("fixed", "inset-0")}></div>',
    "<div",
    '  class="fixed',
    "    bg-black/40",
    '    inset-0"',
    "></div>",
    ""
  ].join("\n");
  assert.deepEqual(
    scanSource(`${app}Tags.svelte`, source).violations.map(
      ({ line, rule }) => `${line} ${rule}`
    ),
    ["3 title-tooltip", "5 hand-rolled-overlay", "6 hand-rolled-overlay"]
  );
});

test("string literals never open comments or carry escapes", () => {
  const svelte = [
    '<input accept="image/*" type="file" />',
    "<button>x</button>",
    '<div title="t" class="z-[5] text-[13px] fixed inset-0">y</div>',
    "<style>",
    "  /* layout */",
    "</style>",
    ""
  ].join("\n");
  assert.deepEqual(
    scanSource(`${app}Accept.svelte`, svelte).violations.map(
      ({ line, rule }) => `${line} ${rule}`
    ),
    [
      "1 raw-control",
      "2 raw-control",
      "3 arbitrary-text-size",
      "3 arbitrary-z-index",
      "3 hand-rolled-overlay",
      "3 title-tooltip"
    ]
  );
  const script = [
    'const glob = "**/*.png";',
    'const sample = "// ui-kit-exempt: example";',
    'const node = document.createElement("button");',
    "window.document.body.appendChild(node);",
    "document.body",
    "  .append(node);",
    "/** Doc. */",
    ""
  ].join("\n");
  assert.deepEqual(
    scanSource(`${app}glob.ts`, script).violations.map(
      ({ line, rule }) => `${line} ${rule}`
    ),
    ["3 raw-control", "4 hand-rolled-overlay", "5 hand-rolled-overlay"]
  );
});

test("reads class and type values per attribute and tags by offset", () => {
  const source = [
    '<Button title="Keep sidebar fixed" data-example="inset-0" />',
    '<div class="fixed"></div><div class="inset-0"></div>',
    '<input aria-label="type=hidden" type="text" />',
    '<input type={"hidden"} name="state" />',
    "<!-- ui-kit-exempt: native tooltip on a truncated name -->",
    "<span",
    "  title={name}",
    "><button>Go</button></span>",
    ""
  ].join("\n");
  const result = scanSource(`${app}Values.svelte`, source);
  assert.equal(result.escapes, 1);
  assert.deepEqual(
    result.violations.map(({ line, rule }) => `${line} ${rule}`),
    ["3 raw-control", "8 raw-control"]
  );
});

test("checks style tokens outside prose attributes, and portals after keywords", () => {
  const source = [
    '<Button title="Use text-[13px] for this example" />',
    '<div class="fixed {open ? "inset-0" : "bottom-0"} z-[5]"></div>',
    "<p class:text-[11px]={small}>x</p>",
    "<script>",
    "  function show(el) {",
    "    return document.body.appendChild(el);",
    "  }",
    "  await document.body.append(el);",
    "  other.document.body.append(el);",
    "</script>",
    '<Popover contentClass="z-[60]" />',
    '<svelte:element this={"div"} class="text-[13px]" />',
    '<div class="fixed {label === "a > b" ? "inset-0" : "x"}" title="Hint"></div>',
    "<style>.a { @apply z-[60]; }</style>",
    ""
  ].join("\n");
  assert.deepEqual(
    scanSource(`${app}Keywords.svelte`, source).violations.map(
      ({ line, rule }) => `${line} ${rule}`
    ),
    [
      "2 arbitrary-z-index",
      "2 hand-rolled-overlay",
      "3 arbitrary-text-size",
      "6 hand-rolled-overlay",
      "8 hand-rolled-overlay",
      "11 arbitrary-z-index",
      "12 arbitrary-text-size",
      "13 hand-rolled-overlay",
      "13 title-tooltip",
      "14 arbitrary-z-index"
    ]
  );
});

test("finds insertions into the page body written with optional chaining", () => {
  const scan = (line) => scanSource(`${app}optional-chaining.ts`, line);
  for (const [line, match] of [
    ["document.body?.append(node);", "document.body?.append("],
    ["document.body?.appendChild(node);", "document.body?.appendChild("],
    ["document.body?.prepend(node);", "document.body?.prepend("],
    ["document.body?.insertBefore(a, b);", "document.body?.insertBefore("],
    ["document?.body.append(node);", "document?.body.append("],
    ["window?.document.body.append(node);", "window?.document.body.append("],
    ["document.body.append?.(node);", "document.body.append?.("],
    [
      "window?.document?.body?.append?.(node);",
      "window?.document?.body?.append?.("
    ]
  ]) {
    assert.deepEqual(
      scan(line).violations.map(({ rule, match }) => ({ rule, match })),
      [{ rule: "hand-rolled-overlay", match }],
      line
    );
  }
  for (const line of [
    "pipWindow.document.body?.append(node);",
    "pip?.document?.body?.append(node);",
    'document.body?.classList.add("busy");',
    "const add = document.body?.append;",
    "// document.body?.append(node);",
    "document.body?.append(node); // ui-kit-exempt: fake reason for this test"
  ]) {
    assert.deepEqual(scan(line).violations, [], line);
  }
});

test("reports page body overlays on one line in source order", () => {
  const line =
    "<div use:portal>{document.body.append(a)}{mount({ target: document.body })}{document.body?.prepend(b)}</div>";
  assert.deepEqual(
    scanSource(`${app}SourceOrder.svelte`, line).violations.map(
      ({ match }) => match
    ),
    [
      "use:portal",
      "document.body.append(",
      "target: document.body",
      "document.body?.prepend("
    ]
  );
});

test("an escape comment covers a whole tag and counts once", () => {
  const source = [
    "<!-- ui-kit-exempt: native tooltip on a truncated name -->",
    "<span",
    '  class="truncate z-[5]"',
    "  title={name}",
    ">{name}</span>",
    "<!-- ui-kit-exempt: native file picker -->",
    '<input type="file" /><button>Send</button>',
    "<script>",
    '  const note = "ui-kit-exempt: not a comment"; document.createElement("button");',
    "</script>",
    ""
  ].join("\n");
  const result = scanSource(`${app}Escape.svelte`, source);
  assert.equal(result.escapes, 2);
  assert.deepEqual(
    result.violations.map(({ line, rule }) => `${line} ${rule}`),
    ["9 raw-control"]
  );
});

test("an unstaged move keeps its existing violations", () => {
  const { cwd, base } = repoWith({
    [`${app}Before.svelte`]: "<button>a</button>\n<select></select>\n"
  });
  try {
    renameSync(
      path.join(cwd, `${app}Before.svelte`),
      path.join(cwd, `${app}After.svelte`)
    );
    assert.deepEqual(checkNewViolations(cwd, base), []);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("an inline escape with a reason exempts its line and the next", () => {
  const source = [
    "<!-- ui-kit-exempt: native file picker -->",
    '<input type="file" />',
    "<button>x</button> <!-- ui-kit-exempt: -->",
    ""
  ].join("\n");
  const result = scanSource(`${app}File.svelte`, source);
  assert.equal(result.escapes, 1);
  assert.deepEqual(
    result.violations.map(({ line }) => line),
    [3]
  );
});

test("scopes the check to app code outside the kit and tests", () => {
  assert.equal(inScope(`${app}A.svelte`), true);
  assert.equal(inScope(`${app}a.ts`), true);
  assert.equal(inScope(`${kit}Button.svelte`), false);
  assert.equal(inScope(`${app}a.test.ts`), false);
  assert.equal(inScope(`${app}tests/A.svelte`), false);
  assert.equal(inScope("not-an-app-root/a.ts"), false);
  assert.equal(inScope(`${app}a.css`), false);
  for (const dir of config.excludeDirs) {
    assert.equal(inScope(`${dir}A.svelte`), false);
  }
});

test("blocks only violations a change adds", () => {
  const existing = '<button>old</button>\n<span title="old">x</span>\n';
  const { cwd, git, base } = repoWith({
    [`${app}Old.svelte`]: existing,
    [`${app}Moved.svelte`]: "<button>a</button>\n"
  });
  try {
    assert.deepEqual(checkNewViolations(cwd, base), []);
    write(
      cwd,
      `${app}Old.svelte`,
      `<p>intro</p>\n${existing.replace("old</button>", "older</button>")}`
    );
    git("mv", `${app}Moved.svelte`, `${app}Renamed.svelte`);
    assert.deepEqual(checkNewViolations(cwd, base), []);
    write(cwd, `${app}Old.svelte`, `${existing}<button>new</button>\n`);
    write(cwd, `${app}New.svelte`, violatingFixture);
    write(cwd, `${kit}Button.svelte`, "<button>kit</button>\n");
    const added = checkNewViolations(cwd, base);
    assert.deepEqual(
      added
        .filter(({ file }) => file.endsWith("Old.svelte"))
        .map(({ line, rule }) => `${line} ${rule}`),
      ["3 raw-control"]
    );
    assert.equal(
      added.filter(({ file }) => file.endsWith("New.svelte")).length,
      11
    );
    assert.equal(
      added.some(({ file }) => file.startsWith(kit)),
      false
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("reads Svelte shorthands, dynamic elements and class directives", () => {
  const source = [
    '<span class="truncate"',
    "  {title}>Help</span>",
    '<svelte:element this={"button"}>Save</svelte:element>',
    "<svelte:element this=button>Go</svelte:element>",
    '<div class="fixed" class:inset-0={open}></div>',
    '<input type="HIDDEN" name="id" /><input type=hidden/>',
    "<p>Use text-[13px] or z-[5] as an example</p>",
    "<!-- ui-kit-exempt: left over after a migration -->",
    "<script>",
    '  mount(Menu, { target: window.document.body }); mount(Sub, { target: document.body.querySelector("#root") });',
    '  const icon = "\u{1F3A8}"; const cls = `',
    'text-[13px]`; document.createElement(\'BUTTON\'); CreateElement("button"); t.onCreateElement("button");',
    "</script>",
    '<span aria-label="Edit {title}">x</span><img alt="Cover of {title}" src="/a.png" /><i aria-label={title}></i><b aria-label=open-{title}></b>',
    "<!-- ui-kit-exempt: one --><!-- ui-kit-exempt: two -->",
    ""
  ].join("\n");
  const result = scanSource(`${app}Shorthand.svelte`, source);
  assert.equal(result.escapes, 3);
  assert.deepEqual(
    result.violations.map(({ line, rule }) => `${line} ${rule}`),
    [
      "2 title-tooltip",
      "3 raw-control",
      "4 raw-control",
      "5 hand-rolled-overlay",
      "10 hand-rolled-overlay",
      "12 arbitrary-text-size",
      "12 raw-control"
    ]
  );
});

test("skips with a warning when the default base is missing", () => {
  const { cwd } = repoWith({ [`${app}A.svelte`]: "<p>a</p>\n" });
  try {
    write(cwd, `${app}B.svelte`, "<button>b</button>\n");
    assert.equal(checkNewViolations(cwd), undefined);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

const shared = `${app}Shared.svelte`;
const other = `${app}Other.svelte`;
const plain = "<p>shared</p>\n";
const raw = "<button>shared</button>\n";
for (const [change, before, devFiles] of [
  [
    "adds a new one and replaces an inherited one in another file",
    { [shared]: plain, [other]: "<button>inherited</button>\n" },
    { [shared]: `${plain}<button>new</button>\n`, [other]: "<Button />\n" }
  ],
  ["removes one", { [shared]: plain + raw }, { [shared]: plain }],
  [
    "adds one it took out of another file",
    { [shared]: plain + raw },
    { [shared]: plain, [`${app}Moved.svelte`]: raw }
  ]
]) {
  /** Leaves `feature` checked out, cut just before dev's commit. */
  const behindDev = () => {
    const repo = repoWith(before);
    repo.git("branch", "feature");
    for (const [file, text] of Object.entries(devFiles))
      write(repo.cwd, file, text);
    repo.git("add", "-A");
    repo.git("commit", "-qm", `dev ${change}`);
    repo.git("checkout", "-q", "feature");
    return repo;
  };

  test(`an explicit base reports nothing for a branch without its own button after dev ${change}`, () => {
    const { cwd } = behindDev();
    try {
      assert.deepEqual(checkNewViolations(cwd, "dev"), []);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test(`an explicit base reports exactly the branch's own button after dev ${change}`, () => {
    const { cwd, git } = behindDev();
    try {
      write(cwd, shared, `<button>own</button>\n${before[shared]}`);
      git("commit", "-qam", "own button");
      assert.deepEqual(
        checkNewViolations(cwd, "dev").map(
          ({ file, line, rule }) => `${file}:${line} ${rule}`
        ),
        [`${shared}:1 raw-control`]
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}

test("an explicit base that is an ancestor of HEAD is compared as it is", () => {
  const { cwd, git, base } = repoWith({
    [`${app}Old.svelte`]: "<button>old</button>\n"
  });
  try {
    for (const name of ["First", "Second"]) {
      write(cwd, `${app}${name}.svelte`, `<button>${name}</button>\n`);
      git("add", "-A");
      git("commit", "-qm", name);
    }
    const addedSince = (ref) =>
      checkNewViolations(cwd, ref).map(({ file }) => file);
    assert.deepEqual(addedSince(base), [
      `${app}First.svelte`,
      `${app}Second.svelte`
    ]);
    assert.deepEqual(addedSince("HEAD^"), [`${app}Second.svelte`]);
    assert.deepEqual(addedSince("HEAD"), []);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("an explicit base with no common ancestor fails and names the commit", () => {
  const { cwd, git, base } = repoWith({ [`${app}A.svelte`]: "<p>a</p>\n" });
  try {
    git("checkout", "-q", "--orphan", "unrelated");
    git("commit", "-qm", "unrelated history");
    assert.throws(
      () => checkNewViolations(cwd, base),
      new RegExp(`${base} has no common ancestor with HEAD`)
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a missing common ancestor is blamed on shallow history only in a shallow checkout", () => {
  const { cwd, git } = repoWith({ [`${app}A.svelte`]: "<p>a</p>\n" });
  try {
    git("branch", "feature");
    git("commit", "-qm", "dev moves on", "--allow-empty");
    const dev = git("rev-parse", "HEAD").trim();
    const message = `Base commit ${dev} has no common ancestor with HEAD; cannot tell which violations this change adds.`;
    git("checkout", "-q", "feature");
    git("commit", "-qm", "feature moves on", "--allow-empty");
    const clone = path.join(cwd, "clone");
    const url = pathToFileURL(cwd).href;
    git("clone", "-q", "--depth=1", "--no-single-branch", url, clone);
    assert.throws(() => checkNewViolations(clone, "origin/dev"), {
      message: `${message} This checkout has shallow history, which may hide the common ancestor: fetch more history (git fetch --unshallow) and run the check again.`
    });
    git("-C", clone, "fetch", "-q", "--unshallow");
    assert.deepEqual(checkNewViolations(clone, "origin/dev"), []);

    git("checkout", "-q", "--orphan", "unrelated");
    git("commit", "-qm", "unrelated history");
    assert.throws(() => checkNewViolations(cwd, dev), { message });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a proposal style built inside the kit passes when features use it through the component", () => {
  const { cwd, base } = repoWith({
    [`${kit}Button.svelte`]: '<button class="btn">{label}</button>\n',
    [`${app}Toolbar.svelte`]: '<Button label="Save" />\n'
  });
  try {
    write(
      cwd,
      `${kit}Button.svelte`,
      [
        "<script>",
        '  let { label, style = "standard" } = $props();',
        "</script>",
        '<button class={style === "proposal-soft" ? "btn btn-proposal-soft text-[13px] z-[1]" : "btn"} title={label}>',
        "  {label}",
        "</button>",
        ""
      ].join("\n")
    );
    write(
      cwd,
      `${app}Toolbar.svelte`,
      '<Button label="Save" style="proposal-soft" />\n'
    );
    assert.deepEqual(checkNewViolations(cwd, base), []);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("reports existing violations and escapes across tracked files", () => {
  const { cwd } = repoWith({
    [`${app}A.svelte`]:
      "<button>a</button>\n<!-- ui-kit-exempt: test -->\n<select></select>\n",
    [`${kit}B.svelte`]: "<button>kit</button>\n"
  });
  try {
    const report = reportAll(cwd);
    assert.equal(report.total, 1);
    assert.equal(report.escapes, 1);
    assert.equal(report.byRule["raw-control"], 1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
