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
2. Register the exact domains with DevFn once per machine and trust DevFn's shared Caddy internal CA (replaces running `caddy trust` on the repository `Caddyfile`):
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
3. Verify prerequisites and trust the manifest:
   ```bash
   npx @devfn/cli doctor --trust
   ```
4. **macOS HTTPS port 443:** On macOS, unprivileged processes cannot bind `127.0.0.1:443`, so DevFn's loopback-only Caddy listens on `:8443` by default (`DEVFN_PROXY_HTTPS_PORT=8443`). To serve portless `https://local.nucleum.app` URLs once ready to switch over from the repository `Caddyfile`, install DevFn's loopback-only packet-filter forward (`npx @devfn/cli forward-443 print` and `install`). Until then, `:8443` URLs work without root privileges.

### Profiles

- `npx @devfn/cli up` (default profile `frontends`): runs Nucleum, Pointron, and Memotron Vite dev servers behind `local.{nucleum,pointron,memotron}.app`.
- `npx @devfn/cli up --profile nucleum` (or `pointron`, `memotron`): runs a single frontend app (for example with `VITE_ACCOUNT_BASE_URL_TEMPLATE=https://nucleum-account-{region}.21n.dev`).
- `npx @devfn/cli up --profile debug-pre`: runs the three `--mode pre` frontend servers behind `debug-pre.{nucleum,pointron,memotron}.app`.
- `npx @devfn/cli up --profile local-node`: runs all three frontends, the local Node account service (`services/account/.env.local`), and the local debug-sink Worker (`/debug-sink/*` with prefix stripping).
- `npx @devfn/cli up --profile local-memory`: runs all three frontends, the in-memory account harness (no PostgreSQL required), and the local debug-sink Worker.
- `npx @devfn/cli up --profile local-multi`: runs all three frontends, all three regional local account Workers (`insouth`, `useast`, `euwest`), and the local debug-sink Worker.
- `npx @devfn/cli up --profile worktree` (or `worktree-nucleum`): runs linked worktrees on unique `*.localhost` internal-TLS routes without colliding with the primary checkout's exact domains.

The checked-in [`Caddyfile`](Caddyfile) remains functional until parity cut-over is completed; DevFn never stops, reconfigures, or adopts a Caddy instance it did not start.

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
