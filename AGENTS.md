# Nucleum Constitution

## Core Principles

### I. Product Context First

Agents MUST confirm the active product context before touching UI or workflow code. They MUST inspect `client/products/*` configurations and the app context exposed from `client/shared-state/app-context` to respect feature gates and product-specific behaviors. Rationale: enforcing product awareness prevents regressions across Nucleus, Memotron, Pointron, and future bundles.

### II. Reuse Shared System

Agents MUST reuse the domain-free `@21n/ui` package and correctly owned state and utilities when delivering changes. `client/ui/elements` is the permanent atomic-control layer, `client/ui/compositions` is the permanent layer for domain-neutral compound UI intended for reuse across capabilities or products, `client/ui/actions` owns generic DOM behavior, `client/ui/icons` owns portable icon assets and rendering, `client/ui/illustrations` owns portable illustrations, `client/ui/branding` owns pure visual brand assets, and package-wide environment and host contracts live in `client/ui/environment` and `client/ui/hosts`. Nothing under `client/ui` may depend directly or transitively on application state, runtime infrastructure, the application shell, products, features, DataFn, persistence, schema, or domain state. Product-connected behavior MUST enter through props or narrow host contracts configured by an application shell or feature owner. Prefer these layers, helpers such as `generateResourceId` and `generateSimpleRandomId`, and correctly owned logic instead of duplicating behavior. Rationale: reuse stays portable only when reusable presentation is independent of Nucleum composition and state.

### III. Safe State & Data Handling

Agents MUST persist preferences with the correct `Preference` enums, sub-variable scopes, and helper APIs. Frontend persistence MUST use the current DataFn runtime and shared resource stores (`client/datafn/`, `client/features/`, and `schema/`) while respecting legacy local persistence, Dexie, and backup/recovery boundaries under `client/persistence`. Remote synchronization MUST align with the account-service DataFn routes, schemas, generated Drizzle mappings, and lookup helpers under `services/account/src/datafn`, `services/account/src/db`, and `services/account/src/lookup`. Rationale: disciplined state management keeps local stores, DataFn sync state, and account-service records consistent across clients and services.

### IV. Verified Delivery via Repo Workflows

Agents MUST run repository scripts (`npm run dev`, targeted Turbo commands, lint, and tests) that correspond to touched surfaces, and document verification steps alongside changes. Code MUST remain free of inline comments while using JSDoc comments for exported symbols, public APIs, and non-obvious functions. Svelte components MUST follow established structure (script, markup, style). Rationale: shared workflows and TDD discipline keep quality high and reproducible.

### V. Security & Secrets Discipline

Agents MUST prevent exposure of credentials or sensitive data. Environment configuration MUST rely on documented variables such as `VITE_PRODUCT`, `VITE_STATIC_URL`, `VITE_ACCOUNT_BASE_URL`, `VITE_ACCOUNT_BASE_URL_TEMPLATE`, `ACCOUNT_*`, `AUTHFN_*`, `DATAFN_*`, `DEBUG_SINK_URL`, `DEBUG_SINK_WRITE_TOKEN`, and cloud credentials required by deployment or lookup integrations. Storage, auth, sync, and observability integrations MUST use vetted helpers in `services/account`, `schema`, `client/datafn`, and Superfunctions packages instead of ad-hoc secret handling. Rationale: consistent security practices safeguard users and hosting environments.

## Onboarding Checklist

### Orientation

- Review `README.md` and `CONTRIBUTING.md` before making changes.
- Recognize the monorepo layout:
  - `client/`: SvelteKit frontends, shared client services, features, and product composition.
  - `client/ui/`: Domain-free portable UI package (`@21n/ui`) with `elements`, `compositions`, `actions`, `icons`, `illustrations`, `branding`, `environment`, and `hosts` subpaths.
  - `client/shared-state/`: Product-independent shared Nucleum client state (`@nucleum/shared-state`) grouped by semantic owner, including app context, appearance, commands, events, files, notifications, preferences, resources, and shortcuts.
  - `client/features/`: Multi-product content capabilities (`@nucleum/features`).
  - `client/surfaces/`: Cross-feature product surfaces (`@nucleum/surfaces`): account, subscription, onboarding, help, settings, sharing, the command surface and super bar search, library, and the phone home hub. Surfaces may compose features; features never import surfaces.
  - `client/shell/`: Application shell (`@nucleum/shell`): navigation and the layered page model (base page, resource page, beside panes, overlays, right panel, full screen) with its split views, the top bar and its context zone, the navigator with access trails, the app menu (left panel), modal chrome, and extension-support layers. App tabs are retired; their retained tab state and live-resource helpers stay in `topNav/tabs`. Base/user application layers live in `client/composition`.
  - `client/datafn/`: Client DataFn runtime (`@nucleum/datafn`).
  - `client/composition/`: Composition root (`configure-hosts.ts`, `global-commands.ts`, `settings-actions.ts`, `shortcuts.config.ts`), base/user application layers under `layers/`, connected chrome under `chrome/`, and root action, loading, and branding adapters. The root source allowlist is enforced by the architecture checker.
  - `client/runtime/`: UI-independent browser transport, application environment context, account authority, native messaging, inference, and logging.
  - `client/config/`: Client product identity, declarative navigation metadata, and command identifiers.
  - `services/account/`: account-service AuthFn, DataFn, SearchFn, debug-sink, local Node, and Cloudflare Worker integrations.
  - `schema/`: Product and DataFn schema (`@nucleum/schema`).
  - `shared/`: Cross-layer types and utilities.
  - `apps/`: Deployable product bundles and e2e Playwright harnesses (Memotron, Pointron, Nucleus, Timear, and `apps/e2e-playwright`).
  - `deployment/`: Infrastructure scripts and CDK stacks.
- Confirm product context through `client/products/*` configurations and the app-context store before editing UI flows.

### Ownership and composition

- Read `docs/architecture/client-boundaries.md` and `docs/architecture/type-ownership.md` before changing package ownership or imports. Those files are the current contracts. Phase journals live in `docs/architecture/history/`.
- Preserve the permanent UI dependency direction: compositions may use elements, actions, icons, illustrations, branding, environment, and hosts; elements, actions, icons, illustrations, branding, environment, and hosts MUST NOT depend on compositions. Keep application, runtime, product, feature, DataFn, persistence, schema, and domain-state imports out of `client/ui`, including through transitive utility imports.
- Keep a domain-neutral composition in `client/ui/compositions` when it has credible future reuse even if only one feature consumes it today. Usage count alone does not determine ownership. Move domain-connected workflows and state access to `client/features` or `client/surfaces`; keep only final product wiring and connected adapters in `client/composition`.
- Supply portable UI with data and behavior through explicit props or narrow contracts under `client/ui/hosts`; keep UI-wide platform and presentation state under `client/ui/environment`. Configure both from the owning composition layer. Do not add compatibility wrappers or a generic service locator.
- Keep generic DOM actions in `client/ui/actions`; place capability-specific actions beside their consumer. Consume the package only through its explicit `@21n/ui/elements`, `@21n/ui/compositions`, `@21n/ui/actions`, `@21n/ui/icons`, `@21n/ui/illustrations`, `@21n/ui/branding`, `@21n/ui/environment`, or `@21n/ui/hosts` subpaths. Do not retain empty workspaces or aliases without implemented exports.
- Keep pure logos, provider marks, and illustrations in UI. Branding that selects a product, reads persistence, resolves account/runtime identity, or otherwise performs application behavior belongs in an explicitly named application adapter that composes portable assets through props.
- Portable-looking presentation in the application shell is not automatically shell-owned. Move neutral renderers such as breadcrumbs and scroll containers to `client/ui/compositions`; keep route, history, resource, product, and shell behavior in explicitly named adapters under `client/shell` that pass structural data and callbacks into UI.
- The concrete shell, URL/history navigation, sidebars, overlays, and product chrome belong in the top-level `client/shell` workspace (`@nucleum/shell`). Features may consume its explicit shell surface when participating in application composition, but MUST NOT import unrelated application workflows. Shell is acyclic: it MUST NOT import composition, surfaces, or products directly or transitively. Product navigation config enters only through `@nucleum/shared-state/product/product-config-host`, and concrete chrome (brand/logo, account avatar, bulk-edit bar, offline status, quick actions, persistent indicators) enters only through optional Svelte snippet props wired by the composition chrome adapters (`client/composition/chrome/`) and the product base layers, which supply quick actions and persistent indicators. Panel actions are the one data exception: base layers pass them as the plain `panelActions` prop (`TopNavPanelAction[]`) on `TopNav`. Pages and resources register their top bar controls only through `client/shell/topNav/contextZone/ContextZoneContent.svelte`; the context zone follows the pane the user last worked in.
- Application-wide context belongs to the named `client/shared-state/app-context` owner. Shared command ports and application-event contracts belong in `client/shared-state/commands` and `client/shared-state/events`; command execution infrastructure lives in `client/surfaces/commands`, action definitions stay with their semantic owners, and final registry assembly lives at the `client/composition` root. Runtime environment state belongs in `client/runtime`, persisted UI preference state belongs in `client/shared-state/preferences`, and migration helpers belong in `client/persistence/migrations`. The generic `client/state`, standalone `client/commands`, `client/events`, `client/layout`, `client/branding`, `client/illustrations`, `client/icons`, and `client/iconsV2` directories and their aliases are permanently retired.
- `client/utils` and `@21n/utils` are retired. Colocate helpers and their tests with semantic owners; do not replace them with generic nested utility buckets.
- Do not create a new catch-all `stores`, `state`, `shared`, or `core` directory. The `client/shared-state` workspace is the single approved home for product-independent shared client state and MUST keep named owners with no root barrel or generic dumping at its root. Colocate feature and domain state with its semantic owner. Product-independent client behavior shared by multiple features or products belongs to a named owner under `client/shared-state`, never directly in the shared-state root.
- `@nucleum/shared-state` may depend on lower-level runtime, DataFn, persistence, schema, and portable UI contracts, but MUST NOT depend directly or transitively on application, feature, or product implementations. Features, the shell, products, and application composition may consume explicit shared-state subpaths. Do not add a shared-state root barrel.
- Account state must not own file processing, deletion confirmation, or subscription workflows. Shared uploads belong in `client/shared-state/files`, and user workflows belong in `client/surfaces/account` or `client/surfaces/subscription`.
- Keep generic UI-state persistence in `client/shared-state/preferences`; retained tab state (retired app tabs), sidebar behavior, and product menu customization belong with the application shell. Headless notification and shortcut state belongs in shared-state. Connected notification rendering and global shortcut execution belong under `client/shell`; shortcut settings presentation belongs under `client/surfaces/settings/shortcuts`. The former `client/application/notifications` and `client/application/shortcuts` paths remain retired; do not recreate them under `client/composition`. Focus owns its scheduled notifications; runtime owns native message delivery.
- Update all callers directly when moving a module. Do not add compatibility re-exports or duplicate entry points. Update feature exports, dependency declarations, retirement rules, and type-inventory destinations with the move.
- Run `npm run check:architecture` and `node tools/check/type-ownership.mjs` for ownership changes. Passing import checks does not replace reviewing semantic ownership or testing workflows.
- Regenerated DataFn mappings must ship with a forward migration when physical database definitions change. Verify both a fresh database and upgrading the checked-in migration history.

### Tooling & Commands

- Use npm workspaces and Turbo tasks; run `npm run dev`, `npm run build`, or filtered commands such as `npm run dev:nucleus` and `npm run build:pointron` when verifying changes.
- Prefer repository scripts over ad-hoc commands to mirror how existing apps are started, built, and tested.

### Local Debugging & Observability

- Use local HTTPS product hosts through DevFn's shared Caddy (`devfn.config.json`, `@devfn/cli >=0.2.0`) — or the legacy repository `Caddyfile` until cut-over — rather than raw localhost, unless the task explicitly targets localhost behavior:
  - Nucleum: `https://local.nucleum.app` -> leased port (preferred `127.0.0.1:5050`).
  - Pointron: `https://local.pointron.app` -> leased port (preferred `127.0.0.1:5001`).
  - Memotron: `https://local.memotron.app` -> leased port (preferred `127.0.0.1:5002`).
  - On macOS without `devfn forward-443` installed, DevFn's loopback-only Caddy serves on `:8443` (`DEVFN_PROXY_HTTPS_PORT=8443`); once `devfn forward-443` is installed after cut-over, the same hosts answer on port 443 without a port suffix. All 15 local names resolve to `127.0.0.1` and `::1` via public DNS (never edit `/etc/hosts`). Trust DevFn's shared Caddy internal CA once for browser and Chrome-extension QA; DevFn never stops or adopts a Caddy it did not start.
- Before diagnosing a local app screen as a frontend bug, verify the account backend is reachable through the local HTTPS proxy. Start the stack with DevFn (`npx @devfn/cli up --profile local-node`) or run the account service directly:
  ```bash
  npm --workspace @21n/account-service run dev:local
  ```
- For cloud-user, login, local-sync, or DataFn failures, check the proxied account endpoints first (append `:8443` to both URLs and the `Origin` header on macOS before `devfn forward-443` is installed):
  ```bash
  curl -k -i https://account-insouth-local.nucleum.app/auth/session
  curl -k -i -X OPTIONS https://account-insouth-local.nucleum.app/datafn/query \
    -H 'Origin: https://local.nucleum.app' \
    -H 'Access-Control-Request-Method: POST'
  ```
  Healthy local signals include `/auth/session` returning an HTTP response from the account service, DataFn preflights returning `204`, and `access-control-allow-origin` matching the active local origin (`https://local.nucleum.app` or `https://local.nucleum.app:8443`).
- Do not confuse the local account API upstream with the debug-sink upstream:
  - `https://account-insouth-local.<product-domain>/debug-sink/*` routes to `localhost:8790`.
  - Normal `/auth/*` and `/datafn/*` account-service traffic routes to `localhost:8787` for `insouth`, `localhost:8788` for `useast`, and `localhost:8789` for `euwest`.
    A `502` on `/auth/session` or `/datafn/*` usually means the account service is not running on the expected account upstream, not that the debug sink is down.
- Debug-sink logging is diagnostic-only and MUST NOT be required for auth or sync behavior. The account service sends debug logs through `DEBUG_SINK_URL` and optional `DEBUG_SINK_WRITE_TOKEN`; production sends nothing without a token. The sink redacts common sensitive fields, but agents MUST still avoid adding logs that expose raw credentials, cookies, OTPs, OAuth codes, tokens, email addresses, private keys, or user content.
- When investigating login, sync, OAuth, or DataFn failures, collect evidence in this order:
  1. Browser console and network status for `/auth/session`, `/auth/regions/lookup`, `/datafn/query`, `/datafn/pull`, `/datafn/push`, and `/datafn/search`.
  2. Account-service terminal logs from `dev:local`.
  3. Caddy route health and upstream port checks.
  4. Database assertions only after the request path is known to be reaching the expected backend.
- For Chrome-extension manual QA, keep using `https://local.nucleum.app` so saved auth state, cookies, CORS, and account authority resolution match the product runtime. Treat raw `http://localhost:5050` auth-shell failures as suspect until reproduced on the local HTTPS product host.

For more developer specific information, overrides -> check `local-context.md`

### Coding Standards

- Default to TypeScript, Svelte, and Tailwind conventions already present in the repo.
- Match existing Svelte component organization: `<script lang="ts">`, markup, then `<style>` if needed, with shared logic kept in stores or utilities.
- Run `npm run check:no-new-inline-comments` to check changed script lines for inline comments.
- Add concise JSDoc comments for exported symbols, public APIs, and functions whose purpose or constraints are not immediately obvious from the implementation.
- Honor accessibility and UX patterns by reusing primitives from `@21n/ui/elements` and domain-neutral compositions from `@21n/ui/compositions`. Connect them to preferences, app state, and workflows only from the owning application, shell, or feature layer.
- Build every control from `@21n/ui`: no raw `<button>`, `<input>`, `<select>` or `<textarea>`, native `title=` tooltips, arbitrary `text-[..]` sizes or `z-[..]` values, or hand-rolled portals and overlays outside `client/ui`. `npm run check:ui-kit-components` (part of `check:static` and the `ui-kit-components` job in the UI kit components workflow) blocks new ones; mark a genuine exception with a `ui-kit-exempt: <reason>` comment on the line, on the line above, or inside the tag.
- Follow naming conventions (`camelCase` for functions, `PascalCase` for components, enums colocated with their owning feature, primitive, runtime, or schema).

### Frontend Guidelines

- When editing preferences, use `preferences.save` with the correct `Preference` enum and scoped variables to avoid clobbering user settings.
- Memoize IDs with helpers such as `generateResourceId` and `generateSimpleRandomId` instead of introducing new randomization logic.
- Handle markdown or node manipulation through utilities like `generateMarkdownText` and `NodularMarkdown` instead of new pipelines.
- Respect feature gating via product checks, including comparisons against `Product.NUCLEUM` and `Product.MEMOTRON`.
- Follow the control hierarchy rules in `docs/design/ui-hierarchy.md`: one background shade per step (`parentBgIndex` names the surface; `bg(parentBgIndex)` is one shade up), one height per row of controls, and one size down for page switchers under a top bar switcher.

### Backend & Shared Code

- Backend modules under `services/account/` own AuthFn, account routing, DataFn sync/search, delivery, rate limits, observability, and local/Worker runtime wiring; reuse helpers in `services/account/src`, `schema`, `shared/utils`, and Superfunctions packages instead of duplicating logic.
- When debugging account/auth/DataFn behavior, inspect `services/account/src/app.ts`, `services/account/src/auth.ts`, `services/account/src/debug-sink.ts`, `services/account/src/datafn/`, and `schema/` before changing frontend code.
- Update generated DataFn/Drizzle mappings, schema definitions, and migrations carefully, and coordinate application-side schema expectations with `schema/datafn.ts`.
- Keep shared types with their domain owner in `schema`, `client/features`, `client/runtime`, or `client/datafn`, aligning serialization logic with these definitions before modifying APIs.
- Fix account-service, AuthFn, DataFn, SearchFn, or Superfunctions bugs at their source package rather than masking them in product UI code.

### Testing & Verification

- Run relevant Turbo tasks such as `npm run test`, `npm run lint`, or targeted `turbo run <task> --filter=<project>` after significant changes.
- For UI work, consider Storybook or component-specific verification when available; otherwise smoke test the affected product app.
- Document manual verification steps in pull requests when automated coverage is lacking.

### End-to-End Test Organization

- Organize Playwright suites by shared product capability when the same behavior exists in multiple products. Capability suites such as `tests/focus/` and `tests/memory/` MUST run through product projects and model real product differences through E2E contracts instead of duplicated product-specific specs.
- Keep cross-cutting capability workflows at the capability root and group resource-specific workflows in plural resource directories such as `nodes/`, `objectives/`, and `tasks/`. Resource test directories MUST use plural names.
- Keep a scoped spec at the capability root unless more than two test files clearly belong to the same subdomain. Do not create a nested directory such as `settings/` for one or two specs; use root files such as `settings.spec.ts` instead.
- Centralize repeated capability setup and user workflows in a root helper such as `memory-test-helpers.ts` or `focus-test-helpers.ts`. Keep feature-specific assertions and editor interactions in their owning spec rather than growing a generic helper with unrelated behavior.
- Seed durable precondition state through the E2E DataFn seed fixture (`seed.focus`, `seed.memory`, `seed.collections`) when that state is not the behavior under test. Prefer seed options such as `isPinnedForQuickFocus`, `objectiveId`, and `parentId` over command-bar or panel setup for fixtures. Keep creation, Capture, pin, link, or other setup UI only when that UI path or its side effects is what the test asserts.
- Use Playwright tags only for cross-cutting selection that folder or file paths cannot express. Keep tags such as `@smoke`, `@context-menu`, `@bulk-editor`, `@record-page`, `@creation`, `@browse`, `@settings`, and `@auth`. Do NOT add tags that mirror a directory or file (for example `@focus-feature`, `@session-items`, `@presets`) or capability-scoped smoke/feature aliases such as `@focus-smoke` or `@memory-feature`; select those suites with paths (`tests/focus/`, `tests/focus/active-session/session-items.spec.ts`) and combine with `@smoke` when needed (`tests/focus/ --grep @smoke`).
- Assert immediate user-visible outcomes directly after UI actions: verify the resulting resource, selected bucket, or visible product surface. An action completing, a toast appearing, a store or runtime mutation, or a search result matching is not sufficient proof when stronger visible-state evidence is available.
- Assert DOM readiness and visibility with Playwright web-first locator assertions so UI mode and trace snapshots record the asserted element. For any-of readiness, use `expectAnyLocatorVisible`; for correlated UI conditions, use `expect(...).toPass()` with locator assertions inside. Do not poll `locator.isVisible()` or `locator.isHidden()` booleans.
- Use `expect.poll` only for non-DOM values such as runtime state, persistence, URLs, browser APIs, or serialized collections. Retained polls MUST include a diagnostic `message`; when the polled state has a user-visible consequence, follow it with a direct locator assertion.
- When a workflow writes data that is expected to persist, Playwright tests MUST make both assertions in order: first verify the immediate visible UI feedback, then cross a persistence boundary by closing and reopening the owning page or panel or by reloading the app and navigating back, and verify the durable data again. Do not remove the immediate UI assertion when adding persistence coverage; neither immediate in-memory state nor the post-reopen assertion substitutes for the other.
- Prefer accessible roles, stable test IDs, E2E surface contracts, resource contracts, and shared navigation helpers over CSS structure or product-name branching. Avoid fixed waits where a locator, URL, or persisted-state condition can be awaited.
- Keep specs cohesive and split them when unrelated workflows make ownership or failure diagnosis unclear. Do not copy large specs, repeated route setup, or fallback chains into new resource suites when a shared helper or contract can express the behavior once.

### Workflow Discipline

- Plan work with TODO tracking when tasks involve multiple steps, and close items as progress is made.
- Prefer absolute paths for tooling interactions to avoid ambiguity in the monorepo.
- Use repository-aware tooling, including ripgrep and apply_patch, rather than manual edits that bypass formatting expectations.

### Safety & Secrets

- Never commit environment secrets; rely on documented environment variables such as `VITE_PRODUCT`, `VITE_STATIC_URL`, account-service `ACCOUNT_*` / `AUTHFN_*` / `DATAFN_*` settings, and debug-sink `DEBUG_SINK_*` settings.
- Treat user data and analytics integrations cautiously; consult existing stores or services before changing persistence behavior.

### Copied Test Code

- Before writing a test, reuse or extend the shared helpers instead of copying setup or assertions: unit-test fixtures in `tests/fixtures/` (`index.ts`, `database.ts`, `file-upload.ts`, `mutations.ts`, `opfs.ts`, `resources.ts`, `agents.ts`) and `tests/utils/`; the account service's `services/account/src/testing/` (`harness.ts`, `routes.ts`, `oauth.ts`, `outbox.ts`, `disposable-postgres.ts`); the Playwright fixtures in `apps/e2e-playwright/tests/fixtures/` (`e2e-test.ts`, `datafn-seed.ts`) and the capability helpers (`focus-test-helpers.ts`, `memory-test-helpers.ts`, `tasks/task-test-helpers.ts`, `active-session/session-test-support.ts`). When adding a new test, build it on those helpers or as a new table of cases (an `it.each`/`test.each` table in Vitest; a `for` loop over cases around `test()` in Playwright, which has no `test.each`) rather than pasting another test's setup. Folding existing copies into a table, `beforeEach` or a file-local factory changes existing tests, so it is allowed only as the exception under Non-Negotiable Change Rules describes; adding a row to an existing table counts as adding a new test, so it is allowed exactly where the MAY add rule there allows new tests, when the existing rows and the shared test body stay unchanged; changing either changes existing tests.
- New copies are flagged in review: the Linear loops' `jscpd-new-clones` local gate and the hand-made review loop's copies check report copied blocks this branch adds that `dev` doesn't have (jscpd 5.4.3 with a 100-token and roughly 10-line minimum, inside one file or across files) as a warning to fix or explain (they don't block yet). Duplication that already exists on `dev` isn't reported, including edits that stay inside existing copies. The checks are a heuristic built on jscpd's baseline, so they can miss some copies (for example a block moved next to its existing copies, or another copy of a block `dev` already repeats); don't rely on silence as proof there's no copy. Check locally with `(B=$(git merge-base origin/dev HEAD) && C=$(mktemp) && trap 'rm -f "$C"' EXIT && (git show "$B:.jscpd.json" 2>/dev/null || echo '{"ignore":["**/node_modules/**","**/dist/**","**/build/**","**/.svelte-kit/**","**/coverage/**","**/__generated__/**","**/*.generated.*","**/*.gen.*","**/*.min.js"]}') > "$C" && npx -y jscpd@5.4.3 -c "$C" --baseline-from-ref "$B" --fail-on-new-clones 0 --format typescript,tsx,javascript,jsx,svelte --min-tokens 100 --min-lines 10 --max-size 1gb --reporters silent .)` (exit 1 with jscpd's `found N new clones` message means new copies; any other error on stderr is a setup or scan failure, not a finding; add `--reporters json --output <temp dir>` to list the copies, marked `isNew`). Like the checks, it compares with the merge base and uses its ignore list (or the checks' defaults when it has none); it is an approximation of them, and can also report an edit inside existing copies that the checks don't count.
- Generated files (such as `services/account/src/db/generated/`) and data tables (such as `client/ui/elements/avatarPicker/avatars.ts`) are listed in `.jscpd.json` and in `sonar.cpd.exclusions` in `.sonarcloud.properties`; add a new one to both instead of reshaping it (the checks read `.jscpd.json` from the base branch, so a new entry applies once it is merged).

### Additional References

- `deployment/README.md` for infrastructure deployment steps.
- Product-specific docs or configs within `client/products/` for feature toggles and navigation.
- Tests under `tests/`, `apps/e2e-playwright/tests/`, package-local `*.test.ts` files, and fixtures such as `apps/e2e-playwright/tests/fixtures/` to understand existing coverage.
- Always validate assumptions by reading nearby code before rewriting patterns, and ask for clarification when unsure.

## Operational Constraints

- Maintain ASCII-only edits unless files already contain extended characters, and prefer JSDoc comments for symbol or function documentation.
- During migrations or refactors, agents MUST NOT introduce intermediary scaffolding, compatibility shims, bridge layers, duplicate config/schema entrypoints, or temporary wrapper APIs unless the user explicitly asks for them. Replace old patterns directly with the target architecture, remove obsolete callers and files in the same change, and stop to ask if a temporary bridge appears unavoidable.

### Non-Negotiable Change Rules

- Any agent fixing issues or bugs, or working on new features, MUST NOT modify existing Playwright or unit tests unless the master explicitly permits each modification. An existing test is one that is already on the branch the pull request starts from.
- Exception (master decision 2026-12-02): an agent MAY change existing Playwright or unit tests only to remove duplication, by moving repeated setup into `beforeEach`, a file-local factory or a shared helper, or by folding copies into a table of cases (`it.each`/`test.each` in Vitest, a `for` loop in Playwright), when every existing case and assertion still runs with the same inputs and expectations. Dropping, skipping or weakening a test, or changing what it checks, still needs the master's permission.
- Agents MUST NOT modify user-facing UI or functionality unless the master explicitly confirms the change.
- Agents MAY add new Playwright or unit tests without asking, in new test files or as new cases in existing ones: new tests, new `it`/`test` blocks, new assertions inside new cases, and a new row in an existing table of cases (`it.each`/`test.each` in Vitest, a `for` loop in Playwright) that leaves the existing rows and the shared test body unchanged (master decision 2026-12-19, Orca item 1115). Apart from the duplication exception above, changing or removing an existing assertion, fixture, expectation or check in an existing test still needs the master's explicit permission.

## Workflow Expectations

- Perform code discovery before changes to avoid reimplementing behavior and to understand adjacent systems, especially `client/datafn/`, `client/features/`, `schema/`, `client/persistence`, and `services/account/src/datafn`.
- Align UI updates with accessibility and interaction patterns established in shared components.
- When introducing infrastructure or backend changes, review `deployment/README.md` and coordinate account-service, DataFn, lookup-store, and Cloud deployments with application expectations.
- Record manual verification steps whenever automated coverage is insufficient, ensuring reviewers can reproduce validation.
- Evaluate extension surfaces under `extensions/` whenever share flows or browser integrations are affected to keep host app and extension behavior cohesive.

## Governance

The Nucleum constitution supersedes conflicting process documents for automated agents. Amendments require maintainer approval, an updated Sync Impact Report, and simultaneous updates to dependent templates. Versioning follows semantic rules: MAJOR for principle removals or redefinitions, MINOR for added principles or material scope expansions, PATCH for clarifications. Compliance is reviewed during major feature plans and code reviews; violations must be remediated before merge.

### Sync Impact Report

- Version change: 1.14.0 to 1.14.1.
- Defined which tests count as existing under the test-change rule (master decision 2026-12-24, Orca item 1533).

- Version change: 1.13.2 to 1.14.0.
- Widened the rule on adding tests: any task, not only new-feature work, may add new test cases to existing test files without master permission (master decision 2026-12-19, Orca item 1115). Apart from the duplication exception, changing or removing an existing assertion, fixture, expectation or check still needs it. No user-facing behavior authorization rules changed.

- Version change: 1.13.1 to 1.13.2.
- Clarified the Local Debugging & Observability guidance to document DevFn 0.2.0 shared local HTTPS Caddy routing (`devfn.config.json`), `:8443` macOS fallback URLs prior to `devfn forward-443`, and coexistence with the retained legacy `Caddyfile` until cut-over (TIDY-482). No principle, test, or user-facing behavior authorization rules changed.

- Version change: 1.13.0 to 1.13.1.
- Enforced the inline-comment rule on changed TypeScript, JavaScript, and Svelte script lines through the static checks. The JSDoc requirement remains in Principle IV.

- Version change: 1.12.1 to 1.13.0.
- Added the Copied Test Code section (master decision 2026-12-02): the shared test helpers to reuse, the new-copies check the loops and the hand-made review loop run (a warning for now), and where generated files and data tables are excluded.
- Added an exception to the rule against modifying existing tests: removing duplication is allowed when every existing case and assertion still runs with the same inputs and expectations. Clarified that a new row in an existing table of cases (`it.each`/`test.each` in Vitest, a `for` loop in Playwright), with the existing rows and shared body unchanged, is a new test. No user-facing behavior authorization rules changed.

- Version change: 1.12.0 to 1.12.1.
- Expanded the Entire hooks section to agent hooks: Claude Code, Codex and Cursor hooks all live in each machine's global agent config, Cursor's through a wrapper that runs Entire in the repo of the first workspace root with Entire set up and enabled, and Entire CLI 0.12.2 is the minimum version. No test or user-facing behavior authorization rules changed.

- Version change: 1.11.3 to 1.12.0.
- Updated the shell charter for the layered page model, the top bar context zone and the navigator's access trails, and the app menu (left panel), and marked app tabs as retired while their retained tab state stays with the shell (TIDY-484, TIDY-487, TIDY-488).
- Updated the shell chrome inventory and added the context-zone registration rule: the search input, capture, and left nav profile section snippets are removed, quick actions, persistent indicators, and panel actions come from product base layers, and page controls enter the top bar only through `ContextZoneContent`.
- Added the super bar search and the phone home hub to the surfaces inventory (TIDY-486, TIDY-489), listed the existing sharing surface there, and documented that panel actions reach `TopNav` as the plain `panelActions` prop. No test or user-facing behavior authorization rules changed.

- Version change: 1.11.2 to 1.11.3.
- Clarified that `docs/architecture/client-boundaries.md` and `docs/architecture/type-ownership.md` are the current contracts, and that the TIDY-477 and TIDY-478 journals live in `docs/architecture/history/`. No principle or workflow changes.

- Version change: 1.11.1 to 1.11.2.
- Renamed the constitution from Tidigit to Nucleum. No principle or workflow changes.

- Version change: 1.11.0 to 1.11.1.
- Renamed the composition-root workspace to `client/composition` (`@nucleum/composition`), flattened the single-purpose branding, paint, and wiring files to its root, and renamed host registration to `configure-hosts.ts`.
- Updated direct imports, workspace metadata, architecture enforcement, current package inventory, and ownership guidance without changing test or user-facing behavior authorization rules.

- Version change: 1.10.1 to 1.11.0.
- Retired client/utils and @21n/utils; colocated helpers and tests with semantic owners.
- Removed workspace/alias/dependency entries and updated architecture enforcement and type inventory.

- Version change: 1.10.0 to 1.10.1.
- Corrected stale command ownership guidance to match the implemented surface runner and application registry assembly.
- Updated application/shell charters and architecture documentation for named transports, account screens, telemetry, sync scheduling and decomposed feature workflows.
- Preserved the existing test and user-facing behavior authorization rules.

- Version change: 1.9.0 to 1.10.0.
- Restricted application source to composition, layers, chrome, branding and paint; retired the remaining workflow and experiment directories.
- Assigned mixed-resource rendering and bulk editing to library, sharing to its surface, OAuth and session resolution to account, diagnostics/errors/support to help, and recovery/update workflows to settings. Modal chrome belongs to shell.
- Extracted runtime host/service-worker/native-message mechanics, shared metadata/timezone/file behavior, and product-configured plan access from application layers. Portable map/capture/quick-access presentation remains in UI with named connected adapters.
- Updated the ownership charters, architecture enforcement, retired-path rules and type-inventory destinations together.

- Version change: 1.8.1 to 1.9.0.
- Made the application shell acyclic: `client/shell` no longer imports `application`, `surfaces`, or `products`; the architecture checker enforces the ban symmetrically with the existing features rule, and the demoted `@nucleum/shell` dependencies on those packages are removed.
- Added the narrow product navigation config host (`client/shared-state/product/product-config-host`, registered from `resource-hosts.ts`) as the only product data the shell reads.
- Injected the five remaining chrome couplings (top nav brand/search/bulk-edit/sync status, left nav profile, app-menu capture) as optional Svelte snippet props wired by the new `client/application/chrome/` adapters; stale paths below are amended accordingly.

- Version change: 1.8.0 to 1.8.1.
- Relocated the base/user application layers (`BaseLayer`, `UserBaseLayer`, `UserLayout`, `AuthGuard`, `ModalLayer`, debug layers), the paint roots (`ComponentResolver`, `AppLoadingView`), and `settingsActionMap` from `client/shell` to `client/application`, since they wire the running product together and were never arrangement-only shell.
- Moved product shortcut defaults (`shortcuts.config.ts`) into `client/application/composition`, already consumed through the `ShortcutHost` contract.
- Relocated `resolveTrialDaysLeft` to `client/runtime/account/plan.utils` and the library resource predicates to `client/shared-state/resources/library.utils`, removing the remaining shell imports of features and subscription surfaces.
- Shell paint resolvers now render named actions through the shared-state action renderer host instead of importing application composition directly.

- Version change: 1.7.0 to 1.8.0.
- Renamed the shared client state workspace from `client/capabilities` to `client/shared-state` (`@nucleum/shared-state`), approving that name as the single shared-state home while retaining the named-owner and no-root-barrel rules.
- Lifted the application shell to the top-level `client/shell` workspace (`@nucleum/shell`); it remains the only app-level layer features may consume.
- Established the top-level `client/surfaces` workspace (`@nucleum/surfaces`) for cross-feature product surfaces (account, subscription, onboarding, help, settings, command, search, library) and enforced that features never import surfaces.
- Narrowed `client/application` toward the composition root, modal orchestration, record presentation, and app-specific integrations.
- Synchronized the architecture references and per-layer charter READMEs; retained existing test and UI authorization rules.

**Version**: 1.14.1 | **Ratified**: 2025-09-27 | **Last Amended**: 2026-12-24

## Agent hooks (Entire)

- Use Entire CLI 0.12.2 or newer. Older versions don't register every Claude Code hook event (for example `stop-failure`), so some sessions go unrecorded.
- Entire's Claude Code, Codex and Cursor hooks live in each machine's global configs: the `settings.json` of every Claude Code config directory you use (`~/.claude/settings.json`, or the one `CLAUDE_CONFIG_DIR` points to), `~/.codex/hooks.json` and `~/.cursor/hooks.json`. Do not add or commit a repo-level `.claude/settings.json`, `.codex/hooks.json` or `.cursor/hooks.json`; `.claude/` stays ignored. Claude Code and Codex run hooks in the session's working directory, so the plain `entire hooks claude-code <event>` and `entire hooks codex <event>` commands work from the global configs.
- `entire enable`, `entire agent add claude-code`, `entire agent add codex` and `entire agent add cursor` write these files into the repo. If you run any of them, remove Entire's entries from the file afterward, and delete the file only if nothing else is left in it. All three are gitignored, so they won't show in `git status`, but agents still run them.
- Cursor runs global hooks from `~/.cursor/`, and Entire skips silently outside a git repository, so the plain `entire hooks cursor <event>` commands record nothing from the global file. Save this wrapper as `~/.cursor/hooks/entire-cursor.sh` (`chmod +x`; it needs `jq` and a POSIX shell, so it covers macOS and Linux, not native Windows). It finds the first workspace root inside a repo where Entire is set up and enabled (the root can be a subfolder), moves to that repo's top level and passes the payload on. In a multi-root workspace only that repo records the session. It skips an event when the workspace root's own `.cursor/hooks.json` already runs Entire for that event and its matcher (if any) matches the event as Cursor applies it, so nothing runs twice. The wrapper tests matchers with jq's regex engine, not Cursor's JavaScript `RegExp`; a project matcher that relies on JavaScript-only syntax (for example `\u0053` escapes) may not match in the wrapper, and that event is then recorded twice:

  ```sh
  #!/bin/sh
  command -v entire >/dev/null 2>&1 || { cat >/dev/null; exit 0; }
  input=$(cat)
  if ! command -v jq >/dev/null 2>&1; then
    echo "entire-cursor.sh: jq not found; Cursor session not recorded by Entire" >&2
    exit 0
  fi
  pick=$(printf '%s' "$input" | jq -r '.workspace_roots[]? // empty' 2>/dev/null |
    while IFS= read -r r; do
      top=$(git -C "$r" rev-parse --show-toplevel 2>/dev/null) || continue
      [ -f "$top/.entire/settings.json" ] || [ -f "$top/.entire/settings.local.json" ] || continue
      on=$(cat "$top/.entire/settings.json" "$top/.entire/settings.local.json" 2>/dev/null |
        jq -s '[.[] | .enabled? | select(. != null)] | if length > 0 then last else true end' 2>/dev/null)
      if [ "$on" = true ]; then printf '%s\t%s\n' "$r" "$top"; break; fi
    done)
  [ -n "$pick" ] || exit 0
  tab=$(printf '\t')
  root=${pick%%"$tab"*}
  top=${pick#*"$tab"}
  case "$1" in
    session-start) event=sessionStart ;; before-submit-prompt) event=beforeSubmitPrompt ;;
    pre-compact) event=preCompact ;; subagent-start) event=subagentStart ;;
    subagent-stop) event=subagentStop ;; session-end) event=sessionEnd ;; *) event=$1 ;;
  esac
  if printf '%s' "$input" | jq -e --arg ev "$event" --arg name "$1" --slurpfile cfg "$root/.cursor/hooks.json" '
    (if $ev == "subagentStart" or $ev == "subagentStop" then (.subagent_type // "")
     elif $ev == "beforeSubmitPrompt" then "UserPromptSubmit"
     elif $ev == "stop" then "Stop"
     else null end) as $value
    | [$cfg[0].hooks[$ev][]?
       | select((.command // "") | test("entire hooks cursor " + $name + "([^a-z-]|$)"))
       | .matcher as $m
       | select($m == null or $m == "" or $m == "*" or $value == null
                or (try ($value | test($m)) catch false))]
    | length > 0' >/dev/null 2>&1; then
    exit 0
  fi
  cd "$top" || exit 0
  printf '%s\n' "$input" | exec entire hooks cursor "$1"
  ```

  Then add one entry per event to `~/.cursor/hooks.json`, keeping existing entries: `{"command": "./hooks/entire-cursor.sh <event>"}` for `sessionStart` -> `session-start`, `beforeSubmitPrompt` -> `before-submit-prompt`, `stop` -> `stop`, `preCompact` -> `pre-compact`, `subagentStart` -> `subagent-start`, `subagentStop` -> `subagent-stop` and `sessionEnd` -> `session-end`.
- If the Claude Code or Codex hooks are missing on your machine, add them to the global config (Claude Code `settings.json`, `~/.codex/hooks.json`), not to this repo. Without the global hooks, that agent's sessions are not recorded.
