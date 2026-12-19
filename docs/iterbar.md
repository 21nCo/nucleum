# Iterbar in local development

[Iterbar](https://github.com/21nCo/devroll/tree/main/products/iterbar) puts a feedback bar on the Nucleum dev server. You
pick an element, leave a comment, and a coding agent reads it over MCP and answers in the same thread.

The setup is committed for the Nucleum app (`apps/nucleus`). It is opt-in and runs only under `vite dev`:

- `@iterbar/vite`, `@iterbar/cli` and `@iterbar/controls` are devDependencies of `@nucleum/app`, from npm, at the same
  release.
- `apps/nucleus/iterbar-gate.ts` holds the one opt-in predicate, `isIterbarDevServe`: true only when Vite serves
  (`command === "serve"`, not `vite preview`) and `ITERBAR=1` is set. `apps/nucleus/vite.config.ts` uses it to add the
  `iterbar()` plugin and to set the compile-time flag `__ITERBAR_DEV_CONTROLS__`. A plain `npm run dev`, `vite preview`,
  the Playwright harness, Storybook and every `vite build` run without the plugin, with the flag `false`.
- `apps/nucleus/src/hooks.client.ts` imports `@iterbar/vite/client`. Without the plugin that module is empty. Only when
  `__ITERBAR_DEV_CONTROLS__` is `true` does the hook load `@iterbar/controls` and `src/iterbar-dev-controls.ts` and
  register the dev controls; builds compile that branch out, so production output contains no Iterbar code.
- The plugin's project root is the repository root, so source locations (`data-iterbar-src`) are repository-relative
  and the daemon keeps its store in `.iterbar/` at the root (gitignored). Every app and extension dev server
  (Nucleum, Memotron, Pointron, Timear, Memotron Share), and the app Storybooks, deny `.iterbar/` through
  `tools/dev-server-fs.mjs`, so a server started without Iterbar cannot serve the feedback or the token.

## Start the bar and its daemon

From the repository root:

```bash
npm run dev:nucleus:iterbar
```

This runs `ITERBAR=1 vite dev --port 5050 --strictPort` in `apps/nucleus`, so stop any other Nucleum dev server first:
Caddy proxies `local.nucleum.app` to port 5050 only. Open the app through Caddy
(`https://local.nucleum.app`, already registered as an Iterbar origin) or on `localhost:5050`. On the first page load the
plugin starts the Iterbar daemon inside the dev server process and logs `Iterbar daemon: http://127.0.0.1:<port>`. The
daemon stops with the dev server.

To check the daemon serves this checkout:

```bash
grep -E '"(projectRoot|port)"' .iterbar/daemon.json
```

`daemon.json` also holds the daemon token, so print only those two fields.

## Connect an agent over MCP

Run the MCP server from the repository root with the installed CLI. `--root` must be the repository root, where the
daemon keeps its store:

```bash
claude mcp add iterbar -- node "$PWD/node_modules/@iterbar/cli/dist/cli.js" mcp --root "$PWD"
```

That registers it in Claude Code's local scope, for you only. For Codex, add the same command to `~/.codex/config.toml`
with absolute paths and a tool timeout longer than the longest `wait_for_feedback` you use:

```toml
[mcp_servers.iterbar]
command = "node"
args = ["/absolute/path/to/nucleum/node_modules/@iterbar/cli/dist/cli.js", "mcp", "--root", "/absolute/path/to/nucleum"]
tool_timeout_sec = 1900
```

The MCP server starts even when no dev server runs; its tools then report `daemon_unavailable` until you start one.

The tools an agent uses in a design pass:

- `wait_for_feedback`: block until a new comment or reply arrives (at most 1,800 seconds per call; loop for longer).
- `get_feedback`: read one thread with its target element, source location and attachments.
- `reply`: answer in the thread; the reply shows in the bar.
- `set_status`: mark a thread in progress, needs info or done.

`list_feedback`, `get_batch`, `list_slots` and `get_slot_picks` cover listing threads, batched comments and variant
slots.

## Variants slots

No `Variants` slots are committed. A design pass adds `@iterbar/svelte` and its slots on its own branch, and collapses
each slot to the picked option, removing the slot code, before the design PR.

## Dev controls: the App menu scenario

In opted-in dev the Nucleum app registers one review scenario in the bar's Dev sheet, under **App menu**. It drives the
existing desktop app menu (the left panel) through the app store's `toggleMenuVisibility`, so the store and navigation
stay in charge of the menu:

| Control | Kind | What it does |
| --- | --- | --- |
| `nucleum.menu.hide` | action | hides the app menu (`toggleMenuVisibility(true)`) |
| `nucleum.menu.show` | action | shows it again (`toggleMenuVisibility(false)`) |
| `nucleum.menu.hidden` | value | `true` while the store hides the menu, including when a route hides it |

Hide and Show set the value explicitly, so running either twice gives the same result. Use an ordinary desktop route
whose menu normally shows, such as `/home`, in a landscape window: the menu never renders in portrait, and routes such
as `/mobilehome` hide it themselves, which the readout follows. Navigation stays in charge: moving to another route
applies that route's own menu state, whatever the controls did before. The app keeps the menu state in memory only, so
a reload also restores the route's own state; runs made over MCP are logged by Iterbar in `.iterbar/control-runs.jsonl`
and listed by `list_feedback`.

To try it, start `npm run dev:nucleus:iterbar`, open `https://local.nucleum.app/home` signed in or in offline mode (the
app shell, and with it the menu, renders only once the app has a session), expand the bar and open **Dev**. The same
controls are on the MCP server registered above:

- `list_controls`: the controls of the connected dev page, with their states.
- `run_control`: runs one, such as `{ "controlId": "nucleum.menu.hide" }`.
- `get_control_state`: reads one, such as `{ "controlId": "nucleum.menu.hidden" }`, or every control without an id.

Pass `pageUrl` on `run_control` and `get_control_state` when more than one dev page is open. Run Hide and Show
without `input`: they take none, and Iterbar records any input a run is given in its run log and in later comment
snapshots.

When you pick an element for a comment, the bar takes a snapshot of the dev controls at that moment. `get_feedback`
returns it as the comment's `devState`: each control's state (here only the `nucleum.menu.hidden` boolean) and the
recent runs (`nucleum.menu.hide` or `nucleum.menu.show`, when they ran and whether you or an agent ran them). Changing
the menu after the pick does not change the snapshot. It holds no app records or handler data.

To see what the commenter saw, open the comment's `pageUrl` yourself at a URL the commenter's tab does not have (the
same page with an extra unused query parameter), pass that `pageUrl` on every `run_control` and `get_control_state`,
and run `nucleum.menu.hide` or `nucleum.menu.show` to match the captured `nucleum.menu.hidden`. Treat the recent runs as
context rather than steps to replay: a navigation after a run can have changed the menu without a run.
