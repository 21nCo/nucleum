# Architecture and app verification

- `npm run check:architecture`: checker tests, source/manifest owner boundaries,
  app alias resolution, consumed workspace exports, and dependency-map parity.
- `npm run check:type-ownership`: recorded destinations and baseline runtime enum declarations.
- `npm run check:no-legacy-runtime`: forbidden retired web data runtime references.
- `npm run check:no-new-inline-comments -- --base <ref>`: added script comments.
  Without a base override, the check uses the merge base with `origin/dev`
  if that ref exists and `HEAD` otherwise.
- `npm run check:ui-kit-components -- --base <ref>`: raw `<button>`, `<input>`,
  `<select>` and `<textarea>`, native `title=` tooltips, arbitrary `text-[..]`
  sizes and `z-[..]` values, and hand-rolled portals or `fixed inset-0` overlays
  that a change adds in Svelte and TS files under `client/`, `apps/` and
  `extensions/`, outside `client/ui` and tests. Comments don't count, and
  neither do element names written inside attribute values or braced
  expressions; style tokens are also skipped in Svelte text content and in
  prose attributes (`title`, `alt`, `placeholder`, `label`, `aria-*`). Per file and rule it counts only violations
  above the base, so existing ones and moved (even unstaged) or edited lines
  pass. A genuine exception carries a `ui-kit-exempt: <reason>` comment
  (`<!-- ... -->` in markup, `//` in scripts and inside tags): it covers its own
  line, the next line and, when either is inside a tag, the whole tag. It compares
  with the merge base of `HEAD` and the given `--base` ref, and fails when the
  two share no history. Without `--base` it uses the `UI_KIT_BASE` environment
  variable when set and not empty, else `origin/dev`. A missing `--base` or
  `UI_KIT_BASE` ref fails; a missing `origin/dev` skips with a warning. CI runs
  it as the `ui-kit-components` job of the UI kit components workflow.
  `npm run report:ui-kit-components` lists every existing violation and counts
  every valid escape comment, used or not (`--report --json` for JSON).
- `node tools/check/architecture.mjs --graph`: observed resolved imports, including type-only and app-host edges.

The owner matrix is acyclic; neither file-level cycles nor aggregate npm peer
cycles are prohibited by that fact alone. Shared routes resolve app-local
assembly in every host configured to use the shared route tree. Framework
modules are external. Missing local targets are reported separately and fail the check.
Tests/specs are excluded from production boundaries; stories are included.
Production workspace dependency and export checks exclude tests and stories.
The external dependency check covers tests and stories, including type imports.
Packages may be declared in the owning workspace or in root dev dependencies.
The baseline records existing undeclared file/specifier pairs. Remove an entry
when the import is removed or its dependency is declared. The two packed SDK
consumer fixtures get their SDK packages from `packages/sdk-common/verify.sh`.
The check writes an `undeclared-test-imports` result for the mistake-checks trial.
Retired imports
remain checked in tests. Unused-file decisions require entrypoint, worker, asset,
and external-host evidence in addition to this static graph.

The inline-comment check writes one `mistake-checks` JSON record per completed
invocation. The trial counts reported violations as catches and records
confirmed false alarms after triage. A null `falseAlarms` field means the
reported violations still need classification.

# App Check Reporter

`tools/check/run-app-checks.mjs` is the repo-root reporter for the four app workspaces covered by the check-fix spec.

## Supported commands

- `npm run check:apps`
- `node tools/check/run-app-checks.mjs --format=json`
- `node tools/check/run-app-checks.mjs --format=text`
- `node tools/check/run-app-checks.mjs --workspace=@nucleum/app --format=json`
- `node tools/check/run-app-checks.mjs --workspace=@memotron/app --format=json`
- `node tools/check/run-app-checks.mjs --workspace=pointron --format=json`
- `node tools/check/run-app-checks.mjs --workspace=timear --format=json`

## Workspace order

The reporter always evaluates workspaces in this deterministic order:

1. `@nucleum/app`
2. `@memotron/app`
3. `pointron`
4. `timear`

If `--workspace` is provided, the reporter filters that list without changing the canonical ordering.

## Output modes

- `json`
  - Canonical automation format.
  - Emits `status`, `generatedAt`, `workspaceOrder`, `results`, and `errors`.
  - Each result includes `workspace`, `cwd`, `exitCode`, `errors`, `warnings`, and `durationMs`.
- `text`
  - Emits one summary line per workspace.
  - Emits classified error lines after the workspace summaries when failures are present.

## Error codes

- `CHK_BASELINE_FAILED`
  - A targeted workspace check exited non-zero.
- `CHK_CONFIG_ROLLBACK`
  - A targeted app tsconfig no longer keeps `strict: true` or `checkJs: true`.
- `CHK_REPORTER_USAGE`
  - The reporter received an unsupported workspace, output format, or argument.

## Path and message rules

- `cwd` and any error `path` values are repository-relative.
- Reporter messages are summary-only and do not echo raw `svelte-check` diagnostics.
