# Iterbar in local development

[Iterbar](https://github.com/21nCo/devroll/tree/main/products/iterbar) puts a feedback bar on the Nucleum dev server. You
pick an element, leave a comment, and a coding agent reads it over MCP and answers in the same thread.

The setup is committed for the Nucleum app (`apps/nucleus`). It is opt-in and runs only under `vite dev`:

- `@iterbar/vite`, `@iterbar/cli` and `@iterbar/controls` are devDependencies of `@nucleum/app`, from npm, at the same
  release.
- `apps/nucleus/iterbar-gate.ts` holds the one opt-in predicate, `resolveIterbarMode`. `apps/nucleus/vite.config.ts`
  uses it twice: it adds the `iterbar()` plugin, and it sets the compile-time flag `__ITERBAR_DEV_CONTROLS__`.
  - `vite dev` with `ITERBAR=1` (`dev`): the plugin serves the bar and starts the daemon, and the flag is `true`.
  - every `vite build` (`build`): the plugin only analyses the build and resolves `@iterbar/controls` to its
    production module, which registers nothing. The flag is `false`, so no bar, daemon or dev control reaches the
    output.
  - a plain `vite dev`, `vite preview`, the Playwright harness and the Storybook dev server (`off`): no plugin, and the
    flag is `false`.
- `apps/nucleus/src/hooks.client.ts` imports `@iterbar/vite/client`, which is an empty module outside opted-in dev. Only
  when `__ITERBAR_DEV_CONTROLS__` is `true` does it load `@iterbar/controls` and `src/iterbar-dev-controls.ts` and
  register the dev controls; the bundler drops that branch everywhere else.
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
as `/mobilehome` hide it themselves, which the readout follows. The controls are page-local and transient: a reload
restores the route's own menu state, and nothing is persisted.

To try it, start `npm run dev:nucleus:iterbar`, open `https://local.nucleum.app/home` signed in or in offline mode (the
app shell, and with it the menu, renders only once the app has a session), expand the bar and open **Dev**. The same
controls are on the MCP server registered above:

- `list_controls`: the controls of the connected dev page, with their states.
- `run_control`: runs one, such as `{ "controlId": "nucleum.menu.hide" }`.
- `get_control_state`: reads one, such as `{ "controlId": "nucleum.menu.hidden" }`, or every control without an id.

Pass `pageUrl` on `run_control` and `get_control_state` when more than one dev page is open.

When you pick an element for a comment, the bar takes a snapshot of the dev controls at that moment. `get_feedback`
returns it as the comment's `devState`: each control's state (here only the `nucleum.menu.hidden` boolean) and the
recent runs (`nucleum.menu.hide` or `nucleum.menu.show`, when they ran and whether you or an agent ran them). Changing
the menu after the pick does not change the snapshot. It holds no app records or handler data. To see what the
commenter saw, replay the runs with `run_control` on a freshly loaded page, never on the commenter's own tab.
