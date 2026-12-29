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

## Local development (DevFn)

Local HTTPS routing for Nucleum product apps, local account backends, and the debug sink is declared in [`devfn.config.json`](devfn.config.json) for `@devfn/cli` (`>=0.2.0`), sharing DevFn's local Caddy instance and internal TLS CA.

### One-time machine setup

1. Ensure the 15 Nucleum local hostnames (`local.<product>`, `debug-pre.<product>`, `account-{insouth,useast,euwest}-local.<product>` for `nucleum.app`, `pointron.app`, and `memotron.app`) resolve strictly to loopback (`127.0.0.1` / `::1`). Public DNS already resolves these names to loopback; DevFn never edits `/etc/hosts` or DNS.
2. Trust the repository manifest first (`@devfn/cli@0.2.0` verifies manifest trust before running `domains register`):
   ```bash
   npx @devfn/cli doctor --trust --profile worktree-nucleum
   ```
3. Register the exact domains with DevFn once per machine:
   ```bash
   for host in \
     local.nucleum.app local.pointron.app local.memotron.app \
     debug-pre.nucleum.app debug-pre.pointron.app debug-pre.memotron.app \
     account-insouth-local.nucleum.app account-useast-local.nucleum.app account-euwest-local.nucleum.app \
     account-insouth-local.memotron.app account-useast-local.memotron.app account-euwest-local.memotron.app \
     account-insouth-local.pointron.app account-useast-local.pointron.app account-euwest-local.pointron.app; do
     npx @devfn/cli domains register "$host" --tls internal
   done
   ```
4. Verify prerequisites and route configuration:
   ```bash
   npx @devfn/cli doctor
   ```
5. Trust DevFn's shared Caddy internal CA in your OS trust store once DevFn's Caddy is running (DevFn configures Caddy with `skip_install_trust`, and `doctor --trust` only trusts the manifest):
   ```bash
   caddy trust --address "127.0.0.1:${DEVFN_PROXY_ADMIN_PORT:-2019}"
   ```
6. **macOS HTTPS port 443 and `:8443`:** On macOS, unprivileged processes cannot bind `127.0.0.1:443`, so DevFn's loopback-only Caddy listens on `:8443` by default (`DEVFN_PROXY_HTTPS_PORT=8443`).
   - When browsing `https://local.<product>:8443`, the client preserves `:8443` on derived local account URLs (`https://account-<region>-local.<product>:8443`).
   - Ensure `services/account/.env.local` includes the `:8443` origins from `services/account/.env.example` (and `:8443` on `ACCOUNT_AUTHORITY`, `ACCOUNT_REGIONS_JSON`, `GOOGLE_OAUTH_REDIRECT_URIS` / `GOOGLE_OAUTH_RETURN_TO`, and any enabled Apple OAuth callback/return allowlists, plus matching `:8443` callback registrations in the OAuth provider console if testing OAuth on `:8443`). For `local-memory` or `local-multi`, export `ACCOUNT_LOCAL_HTTPS_PORT=8443` when local authorities should include `:8443`.
   - Once ready to serve portless `https://local.nucleum.app` URLs after switching over from the repository `Caddyfile`, install DevFn's loopback-only packet-filter forward (`npx @devfn/cli forward-443 print` and `install`).

### Pre-cut-over verification alongside the legacy `Caddyfile`

The checked-in [`Caddyfile`](Caddyfile) remains functional until parity cut-over is completed. DevFn never stops, reconfigures, or adopts a Caddy instance it did not start. DevFn 0.2.3 adds the legacy `vite_dev` connection cap and dial retry window to local worktree and exact-domain routes ([DEV-119](https://linear.app/21n/issue/DEV-119)).

If the legacy repository Caddy is already running on default admin port `2019` (or listener ports `80`/`443`), run DevFn against free proxy ports and a dedicated state directory. Because domain registrations live inside the state directory, trust the manifest, register the 15 domains, and run `doctor` / `up` with the same `--state-dir` and `DEVFN_PROXY_*` values:

```bash
export DEVFN_PROXY_ADMIN_PORT=12019
export DEVFN_PROXY_HTTP_PORT=18080
export DEVFN_PROXY_HTTPS_PORT=18443
export DEBUG_SINK_LOCAL_HTTPS_PORT="$DEVFN_PROXY_HTTPS_PORT"
export DEVFN_STATE_DIR=/tmp/devfn-verify

npx @devfn/cli --state-dir "$DEVFN_STATE_DIR" doctor --trust --profile worktree-nucleum
for host in \
  local.nucleum.app local.pointron.app local.memotron.app \
  debug-pre.nucleum.app debug-pre.pointron.app debug-pre.memotron.app \
  account-insouth-local.nucleum.app account-useast-local.nucleum.app account-euwest-local.nucleum.app \
  account-insouth-local.memotron.app account-useast-local.memotron.app account-euwest-local.memotron.app \
  account-insouth-local.pointron.app account-useast-local.pointron.app account-euwest-local.pointron.app; do
  npx @devfn/cli --state-dir "$DEVFN_STATE_DIR" domains register "$host" --tls internal
done
npx @devfn/cli --state-dir "$DEVFN_STATE_DIR" doctor
ACCOUNT_LOCAL_HTTPS_PORT=18443 npx @devfn/cli --state-dir "$DEVFN_STATE_DIR" up --profile local-memory
```

For `local-node` on `:18443`, also add the matching `:18443` origins and authorities to `services/account/.env.local`. Run `caddy trust --address "127.0.0.1:12019"` once DevFn's Caddy is running if verifying in a browser. DevFn reserves `DEVFN_*` settings for its own process, so pass the same port to the debug-sink launcher as `DEBUG_SINK_LOCAL_HTTPS_PORT`. The launcher adds that port for the three local product origins alongside ports `443` and `8443`. Wrangler still loads the debug-sink credentials from `services/debug-sink/.dev.vars`.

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

- `npx @devfn/cli up` (default profile `frontends`): runs Nucleum, Pointron, and Memotron Vite dev servers behind `local.{nucleum,pointron,memotron}.app`.
- `npx @devfn/cli up --profile nucleum` (or `pointron`, `memotron`): runs a single frontend app (for example with `VITE_ACCOUNT_BASE_URL_TEMPLATE=https://nucleum-account-{region}.21n.dev`).
- `npx @devfn/cli up --profile debug-pre`: frontend-only preview routes matching the legacy `Caddyfile`'s `debug-pre.{nucleum,pointron,memotron}.app` hosts (these stay frontend-only by decision: the only web origins the deployed `pre` account Workers allow are `https://pre.<product>.app`, and the same CORS allowlist also authorizes OAuth return targets, so adding loopback `debug-pre` origins would widen where sign-in can return).
- `npx @devfn/cli up --profile local-node`: runs all three frontends, the local Node account service (`services/account/.env.local`), and the local debug-sink Worker (`/debug-sink/*` with prefix stripping; bare `/debug-sink` routes to the account service).
- `npx @devfn/cli up --profile local-memory`: runs all three frontends, the in-memory account harness (no PostgreSQL required), and the local debug-sink Worker.
- `npx @devfn/cli up --profile local-multi`: runs all three frontends, all three regional local account Workers (`insouth`, `useast`, `euwest`), and the local debug-sink Worker.
- `npx @devfn/cli up --profile worktree` (or `worktree-nucleum`): frontend-only preview routes for linked worktrees on unique `*.localhost` internal-TLS hosts without colliding with the primary checkout's exact domains (same-site local account auth/sync requires the exact product hosts; multi-worktree account routing is tracked separately).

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
