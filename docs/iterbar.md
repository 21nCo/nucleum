# Iterbar in local development

[Iterbar](https://github.com/21nCo/devroll/tree/main/products/iterbar) puts a feedback bar on the Nucleum dev server. You
pick an element, leave a comment, and a coding agent reads it over MCP and answers in the same thread.

The setup is committed for the Nucleum app (`apps/nucleus`). It is opt-in and runs only under `vite dev`:

- `@iterbar/vite` and `@iterbar/cli` are devDependencies of `@nucleum/app`, from npm.
- `apps/nucleus/vite.config.ts` adds the `iterbar()` plugin only when Vite serves (`command === "serve"`) and
  `ITERBAR=1` is set. A plain `npm run dev`, the Playwright harness and every `vite build` run without it.
- `apps/nucleus/src/hooks.client.ts` imports `@iterbar/vite/client`. Without the plugin that module is empty, so
  production builds contain no Iterbar code.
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
