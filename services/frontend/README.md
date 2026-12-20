# Frontend Cloudflare Deployment

This service deploys the Nucleum, Memotron, and Pointron static frontend builds
to Cloudflare Workers Static Assets.

The existing AWS/CDK `turbo-deploy.yml` workflow is intentionally left in place.
Cloudflare frontend deploys use separate workflows and scripts.

## Domains

Frontend routes:

- Dev: `<product>.21n.dev` (21n-dev Cloudflare account, `21n.dev` zone)
- Pre: `pre.<product-domain>`
- Live: `web.<product-domain>`

Current products:

- `nucleum` -> `nucleum.app`
- `memotron` -> `memotron.app`
- `pointron` -> `pointron.app`

The app resolves the account service from the frontend origin, for example:

- `memotron.21n.dev` -> `memotron-account-{region}.21n.dev`
- `pre.pointron.app` -> `account-{region}-pre.pointron.app`
- `web.nucleum.app` -> `account-{region}.nucleum.app`

## Code Deploy

Code/assets deploys do not modify routes.

```sh
npm --workspace @21n/frontend-deploy run deploy:dev -- --products=all
npm --workspace @21n/frontend-deploy run deploy:pre -- --products=nucleum
npm --workspace @21n/frontend-deploy run deploy:live -- --products=memotron,pointron
```

Use `--dry-run` to validate the generated Wrangler config without publishing.
Use `--skip-build` only when `apps/<app>/build/index.html` already exists.

## Route Sync

Routes are synced separately, like the account service. This is intentionally
not part of continuous deploy.

```sh
npm --workspace @21n/frontend-deploy run routes:dev -- --products=all
npm --workspace @21n/frontend-deploy run routes:pre -- --products=all
npm --workspace @21n/frontend-deploy run routes:live -- --products=all
```

The route script preflights all requested Cloudflare zones before creating or
updating routes. If `memotron.app` or `pointron.app` is not visible to the API
token, the run fails before mutating any zone.

Required token permissions:

- Account Workers Scripts edit
- Zone read for each product zone
- Workers routes edit for each product zone

Dev routes use the `21n.dev` zone ID pinned in `config/environments.json`
(`hosts.zoneId`) and the `CLOUDFLARE_DEV_API_TOKEN` secret in CI. Dev deploys
use `CLOUDFLARE_DEV_API_TOKEN` / `CLOUDFLARE_DEV_ACCOUNT_ID`. In CI, pre deploys and
route syncs use the `CLOUDFLARE_DEPLOY_TOKEN_PRE` secret of the `pre` GitHub
environment and live ones use `CLOUDFLARE_DEPLOY_TOKEN_LIVE` of the `live`
environment. Deploys also read that environment's `CLOUDFLARE_ACCOUNT_ID`
variable; route syncs need only the token and the zone configuration. Pre and
live deploys run from `frontend-pre-*` and `frontend-live-*` tags.

Manual `deploy:dev` runs (outside CI, except `--dry-run`) require both `CLOUDFLARE_DEV_ACCOUNT_ID` and
`CLOUDFLARE_DEV_API_TOKEN`. The script maps them to the variables Wrangler
reads and removes any other Cloudflare credentials first. In CI the workflow
already passes the dev credentials as `CLOUDFLARE_ACCOUNT_ID` /
`CLOUDFLARE_API_TOKEN`.

Optional zone ID overrides:

- `CLOUDFLARE_ZONE_ID_NUCLEUM_APP`
- `CLOUDFLARE_ZONE_ID_MEMOTRON_APP`
- `CLOUDFLARE_ZONE_ID_POINTRON_APP`

## WAF Exceptions

The product frontend hosts serve static Worker assets and the SvelteKit app
shell. Cloudflare managed WAF can false-positive on normal `GET`/`HEAD`
navigation and asset requests with OWASP rule `949110: Inbound Anomaly Score
Exceeded`. Sync a host-scoped managed-rules exception for the selected
product/environment:

```sh
npm --workspace @21n/frontend-deploy run waf:dev -- --products=nucleum
npm --workspace @21n/frontend-deploy run waf:pre -- --products=all
npm --workspace @21n/frontend-deploy run waf:live -- --products=all
```

The exception skips only the anomaly block rule configured in
`config/environments.json`; other WAF rules and non-frontend hosts remain
unchanged. Use `--dry-run` to print the rule without Cloudflare credentials.
Remote sync requires a token with zone read and zone WAF write access. The token
can be provided as `CLOUDFLARE_WAF_TOKEN`, or via the same fallback variables
used by route sync.

## GitHub Workflows

- `frontend-cloudflare-deploy.yml`
  - Push to `dev`: deploys all products to `dev`
  - `frontend-pre-*` tag: deploys all products to `pre`
  - `frontend-live-*` tag: deploys all products to `live`
  - Manual dispatch: deploy one product or all products

- `frontend-cloudflare-routes.yml`
  - Manual only; `dev` runs from the `dev` branch, `pre` from a `frontend-pre-*` tag and `live` from a `frontend-live-*` tag (any other ref stops before install)
  - Syncs Worker routes for selected environment/products
  - Release tags (`frontend-pre-*`, `frontend-live-*`, `backend-pre-*`, `backend-live-*`) are protected by a repository tag ruleset: only the repository admin role can create, update or delete them, and the matching GitHub environment still requires its reviewer
