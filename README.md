![hero](nucleum-git-banner.png)

<div align="center">
  <h1>Nucleum</h1>
  <p>Meticulously crafted super apps to help you manage your digital life efficiently.</p>
</div>
<div align="center">

<br />

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](/LICENSE)
[![Tests](https://github.com/21nOrg/nucleus/actions/workflows/tests.yml/badge.svg)](https://github.com/21nOrg/nucleus/actions/workflows/tests.yml)
[![Discord](https://img.shields.io/discord/831815510563749889?logo=discord&logoColor=white)](https://discord.com/invite/9HJqKYTZKg)
[![YouTube](https://img.shields.io/youtube/channel/views/UCEE8Uvy4krxIGXAGy2q5wrA?style=flat&logo=youtube&logoColor=white&color=FF0000&label=@21nCo)](https://www.youtube.com/@21nCo)

</div>

# Applications

| App      | Website                              | Description                                                                                                                                                 |
| -------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Memotron | [memotron.app](https://memotron.app) | **Your memory atlas**, a tool for managing your digital memory and personal knowledge.<br><br>Tags: Digital memory, PKM, Note‑taking, Knowledge management. |
| Pointron | [pointron.app](https://pointron.app) | **Your focus haven**, a tool for tracking your goals and managing your time.<br><br>Tags: Focus, Time tracking, Goals, Events and Task management.          |

*For early access to our new products - please join our Discord [here](https://discord.com/invite/9HJqKYTZKg).

**Note:** All of the above tools are designed for personal use and lack team/group features like collaboration, sharing, etc.

# Self hosting

Currently, only the frontend apps can be self‑hosted on your own server. This means you cannot sync data between devices when self‑hosting. To deploy the offline‑only frontend at your own URL, follow these steps.

1. Clone/Fork this repository
2. This is a turbo repo with `/apps` folder containing apps that can be deployed. Choose the app sub-folder corresponding to the app you want to run.
3. Set the environment variables.
4. Deploy to the provider of your choice

```env
VITE_PRODUCT={{memotron | pointron | nucleum }}
VITE_STATIC_URL=https://cdn.21n.co
```

_Full app deployment including backend will be available soon..._

## Local development with Devroll

Install the npm workspace dependencies, Docker with Docker Compose 2.24.4 or
newer, the PostgreSQL client tools (`pg_isready`), and Caddy. The [Devroll manifest](devroll.config.json) gives each
checkout its own loopback routes. The [Caddyfile](Caddyfile) still serves the
existing local HTTPS workflow.

```bash
npx devroll doctor --trust --profile worktree-local-node
POSTGRES_PASSWORD=test-password npm run dev:worktree
```

Open the Nucleum URL printed by Devroll. The `worktree-local-node` profile
starts a Postgres container, runs the account migrations, and starts the
account service and Nucleum. AuthFn and BillFn use `nucleum_auth`. DataFn and
FileFn use `nucleum_data`. The bind mount is `./.local-postgres` and Postgres
stores its files in the `pgdata` subfolder. Each checkout owns its mount and
container. Only one runtime of a checkout can use that folder at a time: a
second one (`--runtime <name>`) of this profile does not start. The reason stands
in the log of its folder check: `npx devroll logs worktree-postgres-folder --runtime <name>`.
Use the same local password across restarts of that checkout. The
app runs with `VITE_ENV=dev`, so local accounts can open Nucleum without a
subscription from the legacy plan service.

Run `npx devroll ps` to inspect the stack or `npx devroll down` to stop it and
keep its data. Running the startup command again applies outstanding
migrations. The profile uses its own generated account authority and exact
web origin, and sends sign-in emails only to the local account service log.

When testing alongside an existing proxy, use a separate Devroll state
directory and unused HTTP and HTTPS ports. Pass the same state directory and
ports on every Devroll invocation, and set `ACCOUNT_LOCAL_HTTP_PORT` to the
chosen HTTP port for the account service. On macOS and Linux the proxy takes
its settings through a socket file in the state directory, so it needs no
admin port. On Windows also set `DEVFN_PROXY_ADMIN_PORT` to an unused port.
This setup uses HTTP on each checkout's `.localhost` domain.

```bash
export XDG_STATE_HOME="$(mktemp -d)"
export DEVFN_PROXY_HTTP_PORT=18080
export DEVFN_PROXY_HTTPS_PORT=18443
export ACCOUNT_LOCAL_HTTP_PORT="$DEVFN_PROXY_HTTP_PORT"
npx devroll doctor --trust --profile worktree-local-node
POSTGRES_PASSWORD=test-password npm run dev:worktree
```

A shared proxy that a Devroll release before 0.2.0 started keeps running with
its admin port, and `npx devroll doctor` reports it. Run
`npx devroll dev proxy restart` once to change it over. Local names do not
answer for a moment. Update the other projects that use the proxy first,
because older Devroll and DevFn releases cannot add local names to it
afterwards.

### Profile prerequisites

- **`local-multi` / `all`:** Build the account Worker bundle first so `services/account/dist/worker.js` exists, and export the required Cloudflare dev environment variables (`ACCOUNT_DEV_SECRETS_STORE_ID` and `CLOUDFLARE_DEV_ACCOUNT_ID`, plus optional `CLOUDFLARE_DEV_API_TOKEN`; see [`services/account/README.md`](services/account/README.md) for Cloudflare authentication setup):
  ```bash
  npm --workspace @21n/account-service run build
  ```
- **Profiles starting `debug-sink` (`local-node`, `local-memory`, `local-multi`, `all`):** Run the local D1 migrations once so `/debug-sink/v1/logs` has the `debug_logs` table:
  ```bash
  npm --workspace @21n/debug-sink run d1:migrate:local
  ```
- **Local Worker secrets and debug-sink access:** Wrangler does not forward arbitrary shell variables into Worker bindings and loads `.dev.vars` from the directory containing the active Wrangler config (`.dev.vars` and `.dev.vars.*` are gitignored):
  - Account Workers (`local-multi`, `all`): place local secrets (such as `AUTHFN_TOTP_ENCRYPTION_KEY`) in `services/account/.wrangler/.dev.vars`, beside the generated `services/account/.wrangler/wrangler.local.remote-preview.toml`.
  - Debug sink (`local-node`, `local-memory`, `local-multi`, `all`): fails closed by default. Configure `DEBUG_SINK_WRITE_TOKEN` and `DEBUG_SINK_READ_TOKEN` in `services/debug-sink/.dev.vars` (or opt in explicitly with `DEBUG_SINK_ALLOW_UNAUTHENTICATED=true` only for isolated local experiments).

### Profiles

`local-node`, `local-memory`, `local-multi` and `all` work out the account authority, the allowed page origins and the cookie domain from the checkout's own routes, and the debug sink allows the same pages. These values replace the ones in `services/account/.env.local` and in the Worker config. Set `ACCOUNT_LOCAL_HTTP_PORT` when the Devroll proxy uses another HTTP port than its default. Google and Apple sign-in keep their registered HTTPS redirect addresses, so test them through the [Caddyfile](Caddyfile) hosts. An account service started by Devroll refuses those hosts: stop the Devroll stack, then start the account service with `npm --workspace @21n/account-service run dev:local` and the HTTPS values in `services/account/.env.local`.

- `npx devroll up` (default profile `frontends`): runs Nucleum, Pointron, and Memotron Vite dev servers behind worktree-specific `.localhost` routes.
- `npx devroll up --profile nucleum` (or `pointron`, `memotron`): runs a single frontend app without an account service. The deployed dev account Workers refuse these addresses; to use them, follow [Local App Against Dev Workers](services/account/README.md#local-app-against-dev-workers).
- `npx devroll up --profile debug-pre`: frontend-only preview routes for the staging product metadata (these stay frontend-only by decision: the only web origins the deployed `pre` account Workers allow are `https://pre.<product>.app`, and the same CORS allowlist also authorizes OAuth return targets, so adding loopback `debug-pre` origins would widen where sign-in can return).
- `npx devroll up --profile local-node`: runs all three frontends, the local Node account service (`services/account/.env.local`, except for the addresses above), and the local debug-sink Worker (`/debug-sink/*` with prefix stripping; bare `/debug-sink` routes to the account service).
- `npx devroll up --profile local-memory`: runs all three frontends, the in-memory account harness (no PostgreSQL required), and the local debug-sink Worker.
- `npx devroll up --profile local-multi`: runs all three frontends, all three regional local account Workers (`insouth`, `useast`, `euwest`), and the local debug-sink Worker.
- `npx devroll up --profile worktree` (or `worktree-nucleum`): frontend-only preview routes for linked worktrees on unique `*.localhost` HTTP hosts.

## Contributing

Due to the current size of our team, we are not accepting external contributions at this time. We appreciate your interest and understanding.

### License

This project is licensed under the AGPL-3.0 license. See the [LICENSE](LICENSE) file for details.

### Contact

For any questions, security reporting or feedback, please contact us at [hello@21n.co](mailto:hello@21n.co).

❤️ We extend our deepest gratitude to all the [OSS libraries and tools](https://github.com/21nOrg/nucleus/network/dependencies) that made this project possible.

## Code organization

Product bundles in `apps/` compose user-facing features from `client/features/`. `client/ui/` is the domain-free, portable `@21n/ui` package: `elements` owns atomic controls, `compositions` owns reusable compound UI such as charts, breadcrumbs, nested lists, search controls, and time controls, `actions` owns generic DOM behavior, `icons` owns portable icon assets and rendering, `illustrations` owns portable artwork, `branding` owns pure visual brand assets, and `environment` plus `hosts` provide package-wide integration contracts. Portable UI receives product behavior through props or narrow hosts and remains independent of application state, runtime infrastructure, products, features, DataFn, persistence, schema, and domain state. Product-independent Nucleum behavior shared across features or products lives in named subdirectories of `client/shared-state/` and is imported from `@nucleum/shared-state/*`, including command ports and application events; this package must not depend on application, feature, or product implementations. `schema/` owns cross-layer contracts, `client/datafn/` owns storage and sync, and `services/account/` owns the backend. Application composition lives in `client/composition/`; account, settings, sharing, library and other workflows live in `client/surfaces/`; navigation, notification presentation and shortcut execution live in `client/shell`; UI-independent infrastructure lives in `client/runtime/`. State is colocated with app context, runtime, preferences, persistence, shell, or feature owners rather than a generic `client/state` directory.

Start with [system architecture](docs/architecture/system-architecture.md), [data and synchronization](docs/architecture/data-and-sync.md), and [deployment topology](docs/architecture/deployment-topology.md) for repository-wide boundaries. See [client boundaries](docs/architecture/client-boundaries.md) for the current ownership model, [client dependency map](docs/architecture/client-dependency-map.md) for the owner graph and app component chain, [type ownership](docs/architecture/type-ownership.md) for contracts, and [CONTRIBUTING.md](CONTRIBUTING.md) for maintainer orientation. Phase journals live in [docs/architecture/history](docs/architecture/history).
