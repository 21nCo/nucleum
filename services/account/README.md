# Nucleus Account Service

## Environments

Account API domains are product-owned so browser and WKWebView cookies stay
first-party for each app. The same regional Worker deployment is routed from
each product account hostname.

| Environment | Domain pattern | Cookie domain |
| --- | --- | --- |
| local | `https://account-{region}-local.<product-domain>` | `.<product-domain>` |
| dev | `https://<product>-account-{region}.21n.dev` | `.21n.dev` |
| pre | `https://account-{region}-pre.<product-domain>` | `.<product-domain>` |
| live | `https://account-{region}.<product-domain>` | `.<product-domain>` |

Dev runs in the **21n-dev** Cloudflare account (`c801efc2879825babdb9b2534199c4dd`)
on the shared `21n.dev` zone, with single-label hosts so Universal SSL covers
them: web `https://<product>.21n.dev`, account
`https://<product>-account-{region}.21n.dev` (for example
`https://memotron-account-useast.21n.dev`). Because all three products share
the `21n.dev` zone in dev, the dev cookie domain is `.21n.dev` rather than the
per-product domain. Both are driven per environment by `hosts` and
`cookieDomain` in `config/environments.json`; environments without them keep
the default `account-{region}{-env}.<product-domain>` / `.<product-domain>`
shape.

Current product domains:

- `nucleum.app`
- `memotron.app`
- `pointron.app`

Regions:

- `insouth` placed near `aws:ap-south-1`
- `useast` placed near `aws:us-east-1`
- `euwest` placed near `aws:eu-west-2`

## Sync Database

The account service hosts DataFn under `/datafn/*`, but sync data must
use a separate regional database from the AuthFn account database.

Node entrypoints require a URL for the sync database. For a local database,
percent-encode the database username and password separately before substituting them:

```bash
DATAFN_DATABASE_URL="postgres://${LOCAL_DB_USER}:${LOCAL_DB_PASSWORD}@127.0.0.1:5432/nucleus_datafn_sync"
```

Cloudflare Workers require either a `SYNC_DB` Hyperdrive binding or a
`DATAFN_DATABASE_URL` secret. Do not point these at `DATABASE_URL` or
`ACCOUNT_DB`; AuthFn tables and sync tables are intentionally separate.

Deployments apply the committed Drizzle migrations in `drizzle/datafn` to each
selected regional sync database before deploying any Worker. Configure these
environment-scoped GitHub secrets with direct Postgres URLs that verify the
server certificate:

- `DATAFN_INSOUTH_DATABASE_URL`
- `DATAFN_USEAST_DATABASE_URL`
- `DATAFN_EUWEST_DATABASE_URL`

Dev is the one exception. The dev Railway databases present a certificate for
`localhost` signed by a per-instance `root-ca`, so they cannot pass
`verify-full`. Dev deploys instead verify the certificate chain against that
pinned CA and skip only the hostname check. Set the CA PEMs as variables on the
`dev` GitHub environment only:

- `DATAFN_INSOUTH_ROOT_CA_PEM`
- `DATAFN_USEAST_ROOT_CA_PEM`
- `DATAFN_EUWEST_ROOT_CA_PEM`

The migration config uses a pinned CA only when `deploy.mjs` targets `dev`, and
the dev URLs may carry no query parameters other than `sslmode`. Pre and live
deployments require `verify-full` or `sslrootcert=system`; remote Worker and
Node runtime connections require the same.

AuthFn tables live in the regional account database (`DATABASE_URL`), and
their schema comes from AuthFn `getSchema()` through `npm run authfn:generate`.
Deployments apply the committed history in `drizzle/authfn` (journal
`drizzle.__drizzle_migrations_authfn`) to each selected regional account
database before deploying any Worker, with `npm run authfn:migrate`. It takes
a Postgres advisory lock, reads the journal and applies the history on one
session whose `search_path` is `public`, so concurrent runs apply it once and
a schema named after the migrating role never receives the tables. The whole history runs in one
transaction, and every table lock it takes is held until that transaction
commits. What is bounded is each wait and each statement: a 10 s
`lock_timeout` fails a run that waits on the advisory lock or on a busy AuthFn
table, and a 30 s `statement_timeout` fails a statement that runs longer, such
as a slow index build; a failed run rolls back, exits nonzero and can be rerun.
On a database `db:push` built at v2, the baseline skips every existing index
and foreign key without locking its table, and the v3 step locks only
`otp_challenges` (writes wait while its new index builds) and, briefly before
commit, `two_factor_enrollments`. Deploys check every selected region's
DataFn and AuthFn database URL variables before migrating any region, and
stop at the first migration that fails. `authfn:migrate` reads the URL once and
builds its postgres.js client from that parse alone, never from the URL
string. Use the `postgres` scheme, a user with an optional password, exactly
one host with an optional port, and a plain database name (letters, digits,
`_`, `.`, `-`, not only dots, no percent-encoding). The user and password
cannot contain control characters, and the URL cannot contain a fragment.
The only query parameters accepted are `sslmode`,
`ssl` and `sslrootcert`, each at most once (any other key, `application_name`
included, is refused). A remote URL must use `sslmode=verify-full`,
`ssl=verify-full` or `sslrootcert=system` (exact lowercase values; any other
`sslrootcert` is refused) and name its host by DNS name, not IP address; a
loopback URL (`localhost`, `127.0.0.1`) takes no TLS parameter. On a dev
deploy with a pinned CA the chain is checked against that CA and only the
hostname check is skipped. Host, port,
user, password, database and certificate checks are set on the client
itself, so no `PG*` variable and no `NODE_TLS_REJECT_UNAUTHORIZED` can change
them. Before the advisory lock and any DDL, the session checks on the server
that `current_database()` and `session_user` are the parsed database and
user, and that a remote session is encrypted; a mismatch fails the run.
Configure these environment-scoped GitHub secrets, with the optional dev CA
variables `AUTHFN_INSOUTH_ROOT_CA_PEM`, `AUTHFN_USEAST_ROOT_CA_PEM` and
`AUTHFN_EUWEST_ROOT_CA_PEM`:

- `AUTHFN_INSOUTH_DATABASE_URL`
- `AUTHFN_USEAST_DATABASE_URL`
- `AUTHFN_EUWEST_DATABASE_URL`

`db:push` and `db:push:local` stay for local development only; shared
environments use `authfn:migrate`. After changing the AuthFn schema, run
`authfn:generate`, then `authfn:migration:generate`, keep every statement
additive and re-runnable, and verify with `test:authfn:migrations` (Docker).

Optional sync settings:

```bash
DATAFN_DB_POOL_SIZE=5
DATAFN_MAX_PAYLOAD_BYTES=5242880
```

The account service attributes legacy DataFn 0.2.x receipts until
`2027-01-15T00:00:00Z`. Set `DATAFN_LEGACY_RECEIPT_TRANSITION_UNTIL` to an
exclusive ISO date or timestamp to configure the cutoff. Existing legacy
receipts still prevent reapplying the mutation after the cutoff. Keep
the transition configured while legacy receipts remain.

## Files

The account service hosts FileFn under `/files/*`. AuthFn sessions resolve the
FileFn principal (the session `actorId`), unauthenticated requests get `401`,
and a principal reads and writes only its own files unless granted. Unsafe
methods with a cookie session must send the `x-authfn-csrf` header. Uploads
follow the Nucleus policies (100 MB cap, allowed media and document types).

FileFn tables live in the regional DataFn Postgres (`drizzle/filefn`). Before
deploying `/files` to a region, apply its migrations with `region:setup --migrate`
as described under [Secrets Store](#secrets-store). File bytes go to one R2 bucket
per region, configured by:

- `FILEFN_R2_ACCOUNT_ID`, `FILEFN_R2_ACCESS_KEY_ID`,
  `FILEFN_R2_SECRET_ACCESS_KEY`: R2 S3-API credentials. Workers read them from
  the Secrets Store (`secretsStore.names` in `config/environments.json`).
- `FILEFN_R2_BUCKET`: the bucket name; `{region}` is replaced with the
  service's region ID. Workers get the rendered per-region name from
  `filefnR2Bucket` in `config/environments.json`.

Without all four values `/files/*` answers `503 FILEFN_UNAVAILABLE` and the
rest of the service is unaffected. Every `/files` response carries
`X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox;
default-src 'none'`, and file bytes from the proxy download routes are sent with
`Content-Disposition: attachment`, so uploaded content never runs on the
account origin. Dev Workers bind the shared R2 account ID and the two access
key settings for their own region. Local, pre and live list all three settings
in `omitSecretsStoreBindings`. See [Secrets Store](#secrets-store) for the
regional names and how they are provisioned.

### File processing

`fileProcessingMode` in `config/environments.json` (rendered as the
`FILEFN_PROCESSING_MODE` var) selects where uploads are processed: `local`
(the default, on the device only), `remote` (the region's queue and
processing container) or `both`. Every environment is `both`: devices keep
making their thumbnails, and the container also rasters SVGs to the PNG
thumbnails and full render FileFn shows in their place. Backfilling existing
SVGs requires an explicit `backfillMissingRenders` run during the dev rollout
([TIDY-548](https://linear.app/21n/issue/TIDY-548)).

In `remote` and `both` modes each regional Worker gets:

- the `FILEFN_PROCESSING_QUEUE` producer on
  `nucleus-account-<env>-<region>-file-processing`, where FileFn enqueues one
  `filefn.processing` job per completed upload;
- a consumer on that queue that forwards each job to the region's container
  (`services/file-processing`) and acknowledges or retries it from the
  container's answer; a job still failing after 3 retries goes to
  `nucleus-account-<env>-<region>-file-processing-dlq`;
- the `FileProcessingContainer` container and Durable Object, and the
  `FILEFN_PROCESSING_DATABASE_URL` Secrets Store binding
  (`NUCLEUS_ACCOUNT_<ENV>_<REGION>_FILEFN_PROCESSING_DATABASE_URL`), a URL
  with the exact lowercase `sslmode=verify-full` or `ssl=verify-full` and no
  `sslrootcert`: the start check accepts `sslrootcert=system`, but without a
  pinned authority PostgreSQL then refuses the connection;
- on dev only, when the region's `AUTHFN_<REGION>_ROOT_CA_PEM` variable is set
  on the `dev` GitHub environment, that certificate authority as the
  `FILEFN_PROCESSING_DATABASE_ROOT_CA_PEM` var, with
  `FILEFN_PROCESSING_DEPLOY_ENVIRONMENT=dev`. The container then checks the
  database certificate against exactly that authority and the name
  `localhost`, whatever TLS mode the URL names. Without it the rule above
  applies on dev too. Pre and live never render it, and a Worker that has it
  without the dev marker refuses to start the container. The FileFn tables are
  in the region's DataFn database, which on dev runs on the same Postgres
  instance as its account database, so `AUTHFN_<REGION>_ROOT_CA_PEM` and
  `DATAFN_<REGION>_ROOT_CA_PEM` must hold the same authority.

Before switching an environment, create both queues per region, provision each
region with `region:setup`, and [enable the R2 bindings](#set-up-filefn-in-one-region)
after every region is provisioned. Build the container's base image
(`npm --workspace @21n/file-processing run image:base`) before deploying.
Switching back to `local` needs a `deleted_classes` migration for
`FileProcessingContainer`.

Two launchers render less than a deploy. A `--dry-run` deploy (such as
`worker:build`) only builds the Worker bundles, so its config leaves out the
container image and needs no Docker. Each dry run compiles into, and bundles
from, its own directory under `.wrangler/`, so concurrent dry runs never share
`dist/`. The `dev:worker:*` launchers run
`wrangler dev --remote`, which supports neither Queues nor Containers, so
their Workers run in `local` mode with no queue, container or database URL
binding.

On Node (`npm run dev`), `FILEFN_PROCESSING_MODE=remote` or `both` runs the
same processors in the service process after each upload responds, limited
to what its prebuilt sharp decodes: PDF previews and OCR, and HEIC conversion
and OCR, need the container (see `services/file-processing/README.md`).
TIDY-540 does not deliver PDF and HEIC processing on Node; the gap is recorded
as `node-inline-processing-native-codecs` in TIDY-552.

An hourly cron (`0 * * * *`) runs in every mode: it deletes upload sessions
that expired before completing, retries FileFn deletions still owed for
permanently deleted `file` records, runs the purges of deleted accounts, and
removes diagnostic reports received more than 90 days ago. The cron belongs
to the Worker: the Node service, which is for development, has no scheduled
run, so its database keeps expired reports until a Worker runs on it.

`FILEFN_DELETION_MODE` selects how a permanently deleted `file` record
schedules its FileFn deletion. `request` (the default) records it in
`account_file_deletions` around the request. `commit` stores a DataFn commit
event in `__datafn_commit_events` in the deletion's own transaction, sealed
with `DATAFN_COMMIT_EVENT_SECRET` (at least 32 characters; a comma-separated
list rotates, the first entry sealing new events). Only one producer runs at a
time, and rows already in `account_file_deletions` are retried in both modes.
In `commit` mode, the hourly cron and throttled request sweep drain due events
and delete unreferenced files the account owns, so keep every shared environment
on `request` until the pending row migration (TIDY-682) ships and
[TIDY-1202](https://linear.app/21n/issue/TIDY-1202),
[FILE-204](https://linear.app/21n/issue/FILE-204), the FileFn upgrade
([TIDY-800](https://linear.app/21n/issue/TIDY-800)), and the removal of
left-behind copies ([TIDY-1195](https://linear.app/21n/issue/TIDY-1195)) are
done. FileFn 0.8.4 records failed object removals as displaced objects.
Reclaiming those copies still needs the separate cleanup.

Both modes take DataFn's write fence, a row per account in
`__datafn_commit_event_fences` that DataFn creates with the first write: the
writes of one account run one after the other, and a write with a `clientId`
and `mutationId` finds and stores its receipt inside its own transaction, so a
repeated write is recognised even while the first one is still running.
A single `unrelate` that deletes no watched row does not take the fence. The
fence is made for PostgreSQL's default isolation, `READ COMMITTED`: under
`REPEATABLE READ` a save that waited can be refused. Only
`commit` stores events. In `request` mode the plugin's secret seals nothing, so
the service makes a random one and neither stores nor logs it. The Worker reads
`DATAFN_COMMIT_EVENT_SECRET` only in `commit` mode.

When one request sets or replaces a record's file and then deletes the record,
`commit` stores one event for the last file and one for each other file an
applied write of that request set or replaced. That includes the file the record
had before the request, and a file another request replaced in between. Each write keeps
those files in a `nucleum-replaced-files` row of `__datafn_idempotency` until a
deletion of the record commits, so a deletion that fails and is retried later,
alone or with the whole request, still knows them. A deletion DataFn refuses for
good drops the rows kept for it. When every delete of the record in the request
has an `if` guard, only that request's own deletes, or their retries, use the
rows: if another request deletes the record first, the guard refuses them and
the replaced file gets no event. The rows are not events and delete nothing. An event whose
deletion cannot be tied to a full account session, such as one made with an
app-scoped token, is stored with `principalId: null`. It deletes nothing and
stays pending until someone handles it. In `commit` mode the hourly cron logs
`nucleus account file deletion events pending` with two counts: `withAccount`,
and `withoutAccount` for these events. Each region counts its own sync database.
A `withoutAccount` count that keeps growing means files stay stored with nobody
to delete them. To read it directly:

```sql
SELECT count(*) FROM __datafn_commit_events
WHERE type = 'file.record-deleted' AND payload::jsonb ->> 'principalId' IS NULL;
```

Deleting an account also removes its public links.

Deleting an account first records a purge in the regional sync database
(`account_purges`); if that write fails, the deletion is refused. The cron
runs a purge fifteen minutes after it first finds the account gone from
AuthFn, so writes admitted before the deletion have finished; a
purge whose account still exists a day later is dropped. A purge erases
the account's DataFn namespace without change-log tombstones (records,
change log, revisions, grants and public links, and their search entries),
deletes every FileFn file the account owns with its stored objects and its
completed upload sessions without a publication, clears its pending file
deletions, and deletes its row in `billing_discount_tiers` (a database without
that table has nothing to delete). Completed and refused upload sessions with
a publication are kept for FileFn's cleanup, with the uploader's details
cleared (user, file name, metadata, tenant, request keys and tokens). Open
upload sessions are left to FileFn's expiry sweep. The purge stays queued
while an upload is completing or publishing so that it can remove any file
the upload publishes. A purge that fails
part-way is retried with backoff until a DataFn erase and an owner-scoped
FileFn read both report nothing left. Each run deletes at most 200 files
across its purges, so a large account is purged over several runs. DataFn keeps the namespace's sequence
counter row so a reused namespace never repeats a sync cursor.

## Billing

The account service hosts BillFn under `/billfn/*`. Customer billing routes
require a full-app-scope AuthFn session (`actorId` as the billing subject;
cookie mutations require `x-authfn-csrf`), `/billfn/ops/owner` requires the
regional `BILLFN_INTERNAL_TOKEN`, and `/billfn/ops/reconciliation/*` requires
the separate `BILLFN_OPS_TOKEN`. BillFn requires explicit refund authorization.
The account service still returns 403 for `/billfn/subscriptions/refund`.
Checkout and plan changes are not open to customers yet: `/billfn/checkouts` answers 403
for every price in the catalog, and `/billfn/subscriptions/change` always does.
Webhook bodies over 256 KiB answer 413 before signature verification.

The plans and prices are in `src/billing/catalog/catalog.ts`. The table
`billing_discount_tiers` holds the first-purchase discount of each account that
has one. `tsx scripts/import-discount-tiers.ts <legacy-tier-export.json>` loads it
for the region that `DATABASE_URL` names, prints counts only, and changes nothing
on a second run. The purge of an account deleted during an import waits for the
import to end, so the import never leaves a row behind. No deploy runs it.

BillFn tables live in the regional account Postgres (`drizzle/billfn`, journal
`drizzle.__drizzle_migrations_billfn`), alongside AuthFn. `scripts/deploy.mjs`
runs `billfn:migrate` against each selected region's `AUTHFN_<REGION>_DATABASE_URL`
before deploying Workers.

Because `pre` shares live regional database persistence while configuring Dodo
in `test_mode`, `pre` sets `billingEnabled: false` (`BILLFN_ENABLED=false`) in
`config/environments.json` so `/billfn/*` stays disabled there until `pre` has
isolated billing storage. `scripts/deploy.mjs` skips `billfn:migrate` for an
environment with that setting. Every environment lists the four `BILLFN_*` secrets
in `omitSecretsStoreBindings` until its Secrets Store entries are provisioned;
remove them there, then run `secrets:sync:<env>`.

## Running Local Apps Against Account Backends

All local browser flows should go through Caddy so cookies, OAuth redirects, and
same-site behavior use HTTPS app/account domains instead of raw localhost.

First make sure `/etc/hosts` has the entries from the root `Caddyfile`, then
run Caddy from the repo root:

```bash
caddy trust
caddy run --config Caddyfile
```

Useful local app domains:

- Nucleum: `https://local.nucleum.app` -> `localhost:5050`
- Memotron: `https://local.memotron.app` -> `localhost:5002`
- Pointron: `https://local.pointron.app` -> `localhost:5001`

### Local App Against Dev Workers

Use this when the frontend is local but account auth should hit the deployed dev
Cloudflare Workers.

Do not start a local account service. By default, the app derives the account
domain from the current product host. For example, `https://local.memotron.app`
uses `https://account-{region}-local.memotron.app`.

To force a deployed account environment from a local app, start the app with a
regional account URL template:

```bash
VITE_ACCOUNT_BASE_URL_TEMPLATE=https://nucleum-account-{region}.21n.dev npm --workspace @nucleum/app run debug
```

Then open:

```text
https://local.nucleum.app
```

Equivalent app commands:

```bash
VITE_ACCOUNT_BASE_URL_TEMPLATE=https://memotron-account-{region}.21n.dev npm --workspace @memotron/app run debug
VITE_ACCOUNT_BASE_URL_TEMPLATE=https://pointron-account-{region}.21n.dev npm --workspace pointron run debug
```

Notes:

- Dev account Workers allow local app origins in CORS. Note that
  `local.<product-domain>` and `*.21n.dev` are different sites, so the dev
  account session cookie (`.21n.dev`, `SameSite=Lax`) is not sent from a
  `local.<product-domain>` page; cookie-dependent flows need a `*.21n.dev`
  origin.
- `VITE_ACCOUNT_BASE_URL_TEMPLATE` is region-aware. It replaces `{region}` with
  the selected account region, so signup/OAuth/OTP requests go to
  `nucleum-account-insouth`, `nucleum-account-useast`, or
  `nucleum-account-euwest` (on `21n.dev`).
- `VITE_ACCOUNT_BASE_URL` is still supported as an explicit single-authority
  override. Use it only when you intentionally want every selected region to
  hit one backend.

### Account URL Override Matrix

| Local frontend target | Account env vars | Region behavior |
| --- | --- | --- |
| Dev Workers | `VITE_ACCOUNT_BASE_URL_TEMPLATE=https://<product>-account-{region}.21n.dev` | Multi-region |
| Pre Workers | `VITE_ACCOUNT_BASE_URL_TEMPLATE=https://account-{region}-pre.{domain}` | Multi-region |
| Live Workers | `VITE_ACCOUNT_BASE_URL_TEMPLATE=https://account-{region}.{domain}` | Multi-region |
| Local single backend | `VITE_ACCOUNT_BASE_URL=https://account-insouth-local.<product-domain>` | Single backend by design |
| Local multi-region backends | no account URL override while using `https://local.<product-domain>` | Multi-region via `account-{region}-local.<product-domain>` |

Templates also support `{env}`, `{envSuffix}`, and `{domain}` for host-derived
environments. Example:

```bash
VITE_ACCOUNT_BASE_URL_TEMPLATE=https://account-{region}{envSuffix}.{domain}
```

### Local App Against Local Single-Region Backend

Use this for the fastest local account-service development loop against the
Node/Hono entrypoint.

Run the account service:

```bash
npm --workspace @21n/account-service run authfn:migrate:local
npm --workspace @21n/account-service run billfn:migrate:local
npm --workspace @21n/account-service run dev:local
```

Both commands apply the committed histories to the `DATABASE_URL` in
`.env.local`, so sign-in and `/billfn/*` find their tables. Do not run
`db:push:local` on that database afterwards: it drops the BillFn tables but
keeps their migration journal, so `billfn:migrate:local` would not create them
again.

In another terminal, run the app:

```bash
npm --workspace @nucleum/app run debug
```

Then open:

```text
https://local.nucleum.app
```

With a `local.*` app host, the frontend resolves account URLs to local account
domains. For the default `insouth` region:

```text
https://account-insouth-local.<product-domain> -> localhost:8787
```

`dev:local` reads `services/account/.env.local`. A remote database URL must
request verified TLS, normally with `sslmode=verify-full`; for local
development, use a Postgres on `127.0.0.1`, as in `.env.example`. For OTP
testing, keep
`ACCOUNT_EMAIL_LOCAL_DELIVERY=true` if you want local outbox/console delivery
instead of real SendFn delivery.

### Local App Against Local Multi-Region Backend

Use this when testing region lookup, region mismatch, and cross-region routing
from a local app.

Run all local regional Workers:

```bash
npm --workspace @21n/account-service run dev:worker:multi
```

In another terminal, run the app:

```bash
npm --workspace @nucleum/app run debug
```

Then open:

```text
https://local.nucleum.app
```

Caddy routes each local regional account authority for each product domain:

- `https://account-insouth-local.<product-domain>` -> `localhost:8787`
- `https://account-useast-local.<product-domain>` -> `localhost:8788`
- `https://account-euwest-local.<product-domain>` -> `localhost:8789`

The local Worker setup uses local account-service code with Cloudflare Worker
runtime behavior. It is configured to use the dev Hyperdrive IDs, dev KV cache,
and dev Durable Object lookup store so local multi-region behavior matches the
deployed dev topology closely.

Because the local Workers read the dev regional databases, those databases
must already carry the AuthFn schema of your checkout. A deploy to dev applies
the committed history; when your branch adds AuthFn migrations that dev has
not received yet (for example new two-factor columns), queries against the
older schema fail. Merge the migration to `dev` and let the
[coordinated rollout](#coordinated-dev-rollout) finish before running
`dev:worker:*`. Do not run `authfn:migrate` against a dev region yourself. To
try an unmerged migration, apply it to your own local database with
`authfn:migrate:local` and use the
[local single-region backend](#local-app-against-local-single-region-backend).

Those resources live in the 21n-dev account, so the local Workers need
`CLOUDFLARE_DEV_ACCOUNT_ID` and `ACCOUNT_DEV_SECRETS_STORE_ID`. The script
passes the account ID to Wrangler as `CLOUDFLARE_ACCOUNT_ID`. It uses
`CLOUDFLARE_DEV_API_TOKEN` as `CLOUDFLARE_API_TOKEN` when that is set, and
otherwise falls back to your `wrangler login` session. It removes any other
Cloudflare credential variables (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_API_KEY`,
`CLOUDFLARE_EMAIL`, `CF_*`) first. `deploy:dev` does not deploy from a local
machine; see [Coordinated dev rollout](#coordinated-dev-rollout).

You can run one local region when needed:

```bash
npm --workspace @21n/account-service run dev:worker:insouth
npm --workspace @21n/account-service run dev:worker:useast
npm --workspace @21n/account-service run dev:worker:euwest
```

If auth behavior looks stale while switching between these modes, clear browser
storage/cookies for `nucleum.app`, `memotron.app`, or `pointron.app`, especially
the AuthFn session cookies and `authfn:user-region-map`/Nucleus region cache.

## Cloudflare Config Source Of Truth

`services/account/config/environments.json` is the source of truth for
regional account-service infrastructure config:

- account/product domains
- local/dev/pre/live URL shape (`hosts`, `cookieDomain` per environment)
- regional Worker env names
- Hyperdrive IDs
- KV namespace IDs
- Durable Object lookup Worker names
- placement hints
- CORS/OAuth return origins

`wrangler.toml` is intentionally minimal. Deploy and local Worker scripts
generate `.wrangler/wrangler.<env>.<target>.toml` from `environments.json`:
`deploy` for a deploy, `bundle` for a `--dry-run` and `remote-preview` for
`dev:worker:*`.
Generated deploy configs do not contain routes.
Run the route sync scripts when adding a product domain so Cloudflare maps the
product account hostnames to the existing regional Workers.

## Cloudflare Setup Needed

Dev Hyperdrive is configured for all three regions:

- `dev-insouth-nucleum`
- `dev-useast-nucleum`
- `dev-euwest-nucleum`
- `dev-insouth-nucleum-sync`
- `dev-useast-nucleum-sync`
- `dev-euwest-nucleum-sync`

These live Hyperdrive IDs still need to be created and added either to `services/account/config/environments.json` or as GitHub environment variables with the same placeholder names:

- `TODO_LIVE_INSOUTH_HYPERDRIVE_ID`
- `TODO_LIVE_USEAST_HYPERDRIVE_ID`
- `TODO_LIVE_EUWEST_HYPERDRIVE_ID`
- `TODO_LIVE_INSOUTH_SYNC_HYPERDRIVE_ID`
- `TODO_LIVE_USEAST_SYNC_HYPERDRIVE_ID`
- `TODO_LIVE_EUWEST_SYNC_HYPERDRIVE_ID`

Dev and local resources (Hyperdrive, KV, Secrets Store) live in the 21n-dev
Cloudflare account; pre/live resources live in the production account.

KV namespaces are already created:

- dev/local (21n-dev): `c4418eae3ce44ae9a8e002fab3cbf44f`
- pre cache: `72bb56e048d941ec92aad94df99d9e36`
- live: `18a83200ea7542fa9b6929257711065b`

Pre is configured to use live DB/lookup persistence with a separate pre KV cache and `nucleus_pre` cookie prefix.

## Secrets Store

Worker secrets are bound through Cloudflare account-level Secrets Store so
regional Workers do not each maintain duplicated secret values.

Configured stores:

- pre/live (production account) `default_secrets_store`:
  `3bc19f61d4d8498d9fa50d7175085316` (top-level `secretsStore.storeId`)
- dev/local (21n-dev account): the `ACCOUNT_DEV_SECRETS_STORE_ID` environment
  variable (GitHub `dev` environment variable in CI; shell or
  `.env.local`/`.env.<env>` for `secrets:sync`) supplies the store ID. The
  per-environment `secretsStoreId` stays the placeholder
  `REPLACE_WITH_21N_DEV_SECRETS_STORE_ID`, and deploys, `secrets:sync:dev`
  and local Worker dev refuse to run until the variable is set.

Secret names are generated from `services/account/config/environments.json`:

- `NUCLEUS_ACCOUNT_{ENV}_RESEND_API_KEY`
- `NUCLEUS_ACCOUNT_{ENV}_GOOGLE_OAUTH_CLIENT_ID`
- `NUCLEUS_ACCOUNT_{ENV}_GOOGLE_OAUTH_CLIENT_SECRET`
- `NUCLEUS_ACCOUNT_{ENV}_APPLE_OAUTH_CLIENT_ID`
- `NUCLEUS_ACCOUNT_{ENV}_APPLE_JWT`
- `NUCLEUS_ACCOUNT_{ENV}_APPLE_OAUTH_CLIENT_SECRET`
- `NUCLEUS_ACCOUNT_{ENV}_APPLE_TEAM_ID`
- `NUCLEUS_ACCOUNT_{ENV}_APPLE_KEY_ID`
- `NUCLEUS_ACCOUNT_{ENV}_DATAFN_OPENSEARCH_URL`
- `NUCLEUS_ACCOUNT_{ENV}_DATAFN_OPENSEARCH_API_KEY`
- `NUCLEUS_ACCOUNT_{ENV}_BILLFN_DODO_API_KEY`
- `NUCLEUS_ACCOUNT_{ENV}_BILLFN_DODO_WEBHOOK_SECRET`
- `NUCLEUS_ACCOUNT_{ENV}_BILLFN_INTERNAL_TOKEN`
- `NUCLEUS_ACCOUNT_{ENV}_BILLFN_OPS_TOKEN`
- `NUCLEUS_ACCOUNT_{ENV}_FILEFN_R2_ACCOUNT_ID`
- `NUCLEUS_ACCOUNT_{ENV}_{REGION}_FILEFN_R2_ACCESS_KEY_ID`
- `NUCLEUS_ACCOUNT_{ENV}_{REGION}_FILEFN_R2_SECRET_ACCESS_KEY`

All three dev Workers share `NUCLEUS_ACCOUNT_DEV_FILEFN_R2_ACCOUNT_ID`.
Each dev Worker binds the two names below for its own region.

| Region | Access key ID name | Secret access key name |
| --- | --- | --- |
| insouth | `NUCLEUS_ACCOUNT_DEV_INSOUTH_FILEFN_R2_ACCESS_KEY_ID` | `NUCLEUS_ACCOUNT_DEV_INSOUTH_FILEFN_R2_SECRET_ACCESS_KEY` |
| useast | `NUCLEUS_ACCOUNT_DEV_USEAST_FILEFN_R2_ACCESS_KEY_ID` | `NUCLEUS_ACCOUNT_DEV_USEAST_FILEFN_R2_SECRET_ACCESS_KEY` |
| euwest | `NUCLEUS_ACCOUNT_DEV_EUWEST_FILEFN_R2_ACCESS_KEY_ID` | `NUCLEUS_ACCOUNT_DEV_EUWEST_FILEFN_R2_SECRET_ACCESS_KEY` |

### Set up FileFn in one region

Run from the repository root in a terminal with an unlocked OS key store.
For dev, set `CLOUDFLARE_DEV_ACCOUNT_ID` and `ACCOUNT_DEV_SECRETS_STORE_ID` to
the 21n-dev account and store IDs. For pre or live, set `CLOUDFLARE_ACCOUNT_ID`
to the production account ID. Have a token with **Secrets Store Write** for
that account and the credentials for the selected region ready to enter when
asked. For dev's pinned root CA, export `DATAFN_<REGION>_ROOT_CA_PEM` in the
terminal for the migration. Set `AUTHFN_<REGION>_ROOT_CA_PEM` on the `dev`
GitHub environment for the processing container. Both must hold the same
certificate. Use the uppercase region name in both variables.

```bash
npm --workspace @21n/account-service run region:setup -- dev insouth --migrate
```

Replace `dev insouth` with your environment and region (`insouth`, `useast`, or
`euwest`). For writes or migrations on `pre` or `live`, type that environment
name to confirm. Omit `--migrate` to provision the store without applying tables.

The command shows the names that exist or are missing. It asks privately for
missing R2 values and the processing database URL and sends them straight to
Cloudflare. Prepare the processing URL using the TLS rules under
[File processing](#file-processing). Enter the regional DataFn database URL
for migrations separately when prompted for `DATAFN_DATABASE_URL`.
The command keeps that URL in the OS
key store for the region and keeps the Cloudflare token for the account and
environment. It uses no `.env` files. If the configuration names a shared list
cursor key and it is absent, the command generates it once. Existing Secrets
Store values stay in place and cannot be read back.

Rerun the same command after an interruption to continue with what is missing.
To enter a saved value again, add `--change DATAFN_DATABASE_URL` or
`--change CLOUDFLARE_SECRETS_STORE_TOKEN`. If the saved URL caused a migration
to fail, use `--change DATAFN_DATABASE_URL --migrate`.

If an existing R2 setting or processing database URL is wrong, give the
setting name shown by the command to the operator authorized to correct its
Secrets Store entry. Rerun setup once they confirm the correction. Keep any
generated list cursor key in place.

After provisioning every region in the environment, enable the R2 bindings
before deploying. In `services/account/config/environments.json`, remove
`FILEFN_R2_ACCOUNT_ID`, `FILEFN_R2_ACCESS_KEY_ID`, and
`FILEFN_R2_SECRET_ACCESS_KEY` from that environment's `omitSecretsStoreBindings`
where listed. If the Worker still omits these bindings, `/files` returns
`503 FILEFN_UNAVAILABLE` even after the store is provisioned.

Run with `--forget` by itself to remove the selected region's saved migration
URL and its environment's saved token from this computer. Other regions in
that environment will need the token again. This leaves the Secrets Store
entries in place. Worker availability follows the configuration described
under [Files](#files).

`secrets:sync` skips templates containing `{REGION}`, including with `--replace`.

An environment can list binding names in `omitSecretsStoreBindings` to leave
optional secrets out of its Worker config and `secrets:sync`. Local and dev
omit `DATAFN_OPENSEARCH_URL` and `DATAFN_OPENSEARCH_API_KEY` until those
secrets exist in the 21n-dev store; OpenSearch search stays disabled while
`DATAFN_OPENSEARCH_URL` is unset. Remove the entry once the secrets are added.

All three dev regional Workers bind `AUTHFN_TOTP_ENCRYPTION_KEY` to
`NUCLEUS_ACCOUNT_DEV_AUTHFN_TOTP_ENCRYPTION_KEY` in the shared 21n-dev Secrets
Store. Local Wrangler, pre and live omit this Secrets Store binding. For
local Node or Worker development, provide `AUTHFN_TOTP_ENCRYPTION_KEY` through
the runtime's private environment. Use a base64-encoded 32-byte key. Keep the
key stable wherever the same encrypted enrollments are used. Authenticator
operations require a usable key. Password sign-in for accounts without TOTP
continues to work when the key is unavailable.

The account service restricts who can enroll an authenticator, because a user
who enrolls on one Worker is locked out on any other Worker that shares the
enrollment storage without the same key. Two settings per environment in
`config/environments.json` decide who may enroll. They are deployed as Worker
variables:

| Setting | Worker variable | Meaning |
| --- | --- | --- |
| `totpEnrollmentTestAccountIds` | `AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS` | Account IDs (not email addresses) that may enroll while enrollment is restricted |
| `totpEnrollmentOpen` | `AUTHFN_TOTP_ENROLLMENT_OPEN` | `true` lifts the restriction for every signed-in user |

The restriction fails closed: any value of `AUTHFN_TOTP_ENROLLMENT_OPEN` other
than `true`, or none, leaves enrollment to the listed test accounts, and with no
list nobody can enroll. Everyone else gets HTTP 403
`AUTHFN_2FA_ENROLLMENT_FORBIDDEN` when starting or confirming an enrollment.
Sign-in, recovery codes and disabling two-factor are not restricted, so existing
enrollments keep working wherever the key resolves. The Worker takes both
settings from its current bindings on every request, so a missing binding counts
as unset. The Node service reads the same two variables from its process
environment.

Binding the key in pre or live, deploying it, running checks in live, and
lifting the restriction each need separate owner approval. In order:

1. Verify the resolved account database and AuthFn namespace for every regional
   Worker that can read the enrollments, including pre and live. Follow each
   `ACCOUNT_DB` Hyperdrive binding to its actual database and schema, including
   when the override names match.
2. Make every Worker sharing enrollment storage resolve the same stable
   `AUTHFN_TOTP_ENCRYPTION_KEY`. Use the corresponding Secrets Store entries
   `NUCLEUS_ACCOUNT_PRE_AUTHFN_TOTP_ENCRYPTION_KEY` and
   `NUCLEUS_ACCOUNT_LIVE_AUTHFN_TOTP_ENCRYPTION_KEY`. Remove
   `AUTHFN_TOTP_ENCRYPTION_KEY` from the participating environments'
   `omitSecretsStoreBindings` and verify the rendered regional bindings.
3. Get separate owner approval before you create a test enrollment or verify
   sign-in in live. Then add a test account's ID to
   `totpEnrollmentTestAccountIds` and deploy. Enroll that account and, where
   storage is shared, verify its authenticator sign-in in each participating
   environment. Until the key is bound, authenticator operations fail closed, as
   on AuthFn 0.8.0 without a key resolver.
4. Only after every Worker sharing that storage resolves the same key and step 3
   has passed, set `totpEnrollmentOpen` to `true` for each participating
   environment and deploy. Set it back to `false` to restrict new enrollments
   again.

Sync missing secrets from local env files:

```bash
npm --workspace @21n/account-service run secrets:sync:local
npm --workspace @21n/account-service run secrets:sync:dev
npm --workspace @21n/account-service run secrets:sync:pre
npm --workspace @21n/account-service run secrets:sync:live
```

Use `-- --replace` to update existing Secrets Store values:

```bash
npm --workspace @21n/account-service run secrets:sync:dev -- --replace
```

For values copied into the store, including the shared dev
`FILEFN_R2_ACCOUNT_ID`, the sync script reads `services/account/.env.local`
first and then `services/account/.env.<env>`. The environment-specific file
takes precedence. Shell variables can override the Cloudflare credentials
and the Secrets Store ID used to connect.

Local and dev (21n-dev account) read only `CLOUDFLARE_DEV_ACCOUNT_ID` and
`CLOUDFLARE_DEV_API_TOKEN` (set per environment by `cloudflareCredentialsEnv`)
and never fall back to the production variables. A store ID override in
`ACCOUNT_DEV_SECRETS_STORE_ID` can also come from those env files.

In CI, pre deploys use the `CLOUDFLARE_DEPLOY_TOKEN_PRE` secret and live deploys
use `CLOUDFLARE_DEPLOY_TOKEN_LIVE`, each from its own GitHub environment and with
that environment's `CLOUDFLARE_ACCOUNT_ID` variable; the workflow passes the token
to the scripts as `CLOUDFLARE_API_TOKEN`.

Pre/live runs outside CI require `CLOUDFLARE_ACCOUNT_ID` plus one token in this order:

1. `CLOUDFLARE_SECRETS_STORE_TOKEN`
2. `CLOUDFLARE_API_TOKEN`
3. `CLOUDFLARE_USER_TOKEN`

Sync the OpenSearch URL and API key for every environment before deploying the
account DataFn search surface. Pre/live account and search values still need to
be synced before deploying those environments.

## Deployments

The CI path expects Superfunctions/AuthFn/ApiFn packages to be published on the
public npm registry. It intentionally does not clone or authenticate against a
private Superfunctions repository.

Dev deploys only through the [coordinated rollout](#coordinated-dev-rollout).
Pre and live deploy from their release tags; the scripts are:

```bash
npm --workspace @21n/account-service run deploy:pre
npm --workspace @21n/account-service run deploy:live
```

Deployments apply regional DataFn, AuthFn, and BillFn database migrations, then update Worker code,
vars, bindings, placement, and Durable Object migrations. They intentionally do
not create or mutate custom-domain routes.

CI deploys:

- every push to `dev` -> all dev regions
- `backend-pre-<version>` tags -> all pre regions
- `backend-live-<version>` tags -> all live regions

The CI Cloudflare token needs Worker deploy permissions, access to the
configured Hyperdrive/KV/DO bindings, and permission to bind Secrets Store
secrets. It does not need Workers Route edit permissions.

### AuthFn 0.10.0 release order

1. Deploy `frontend-pre-<version>` or `frontend-live-<version>` first. Wait for
   the Nucleum, Memotron and Pointron jobs in [Frontend Cloudflare Deploy](../../.github/workflows/frontend-cloudflare-deploy.yml)
   to succeed. Match each job's reported Worker version to the active deployment
   for that product and environment in Cloudflare. At the run's checkout SHA,
   verify that `client/package.json` and `client/surfaces/package.json` pin
   `@authfn/client` to `0.6.2` and that `package-lock.json` resolves that version.
2. After all three frontend deployments are verified, cut the matching
   `backend-pre-<version>` or `backend-live-<version>` tag. After the backend
   rollout, verify cookie-authenticated **Set password** in a freshly loaded
   web app. Tabs opened before the frontend rollout need a reload to pick up the
   SDK that sends the CSRF header required by AuthFn 0.10.0.

### AuthFn placement backfill

The account service writes an AuthFn identity placement for each new user and a
credential placement for each new personal access token into the region lookup
store. Users and tokens created before that release need one backfill run per
region, after every regional Worker of the environment runs it:

```bash
DATABASE_URL=<that region's AUTHFN_<REGION>_DATABASE_URL> \
  npm --workspace @21n/account-service run placements:backfill -- \
  --environment=<dev|pre|live> --region=<insouth|useast|euwest>
```

`--environment` writes to that environment's lookup Durable Object. Only a
Worker can reach it, so the script runs a token-guarded relay Worker on
loopback through `wrangler dev --remote` for the length of the run; nothing is
deployed. It takes the same Cloudflare credentials as `dev:worker:*`. For a dev
database reached through a pinned CA, also set
`AUTHFN_DEPLOY_ENVIRONMENT=dev` and `AUTHFN_DEV_ROOT_CA_PEM` to the region's
`AUTHFN_<REGION>_ROOT_CA_PEM`, as `deploy.mjs` does. Without
`--environment` the script writes to the DynamoDB table in
`AUTHFN_REGION_LOOKUP_TABLE`, as the Node service does. The run prints counts
only, and running it again changes nothing. `conflicts` counts users whose
placement another region already holds.

Deleting an account tombstones its identity placement. If the lookup store is
down at that moment, the Worker's hourly account purge repeats the tombstone
until it succeeds. The Node service does not run account purges, so there the
placement stays active until a purge runs for its region.

### Password hash cost

AuthFn 0.13.0 can write a stronger password hash that AuthFn 0.10.0 cannot
read. `ACCOUNT_PASSWORD_POLICY` in `src/auth/plugins.ts` keeps the older cost,
so a rollback to a 0.10.0 release locks nobody out. Change it to `current` in a
later release, once no environment can roll back to 0.10.0; each password is
then upgraded at its next sign-in.

### Coordinated dev rollout

On a push to `dev` or a manual dev run of [Account Service Deploy](../../.github/workflows/account-service-deploy.yml),
the workflow applies the regional DataFn, AuthFn, and BillFn migrations, deploys the
lookup and regional account Workers, then deploys Nucleum, Memotron, and
Pointron from the same commit. Each stage starts after the previous one
succeeds. Manual dev runs also require all three regions: `insouth`, `useast`,
and `euwest`. Account releases must serve the existing frontends during the rollout.

A queued run whose commit is no longer the `dev` tip when it starts skips every
deploy stage with a notice and deploys nothing. The dev phases also check the
current `dev` commit before writing, so a run fails if `dev` moves during the
rollout. Use the coordinated workflow for dev releases, and start a fresh run if
the current `dev` commit has no active or successful rollout.
Standalone manual dev frontend deploys share the rollout lock and check the
current dev commit and AuthFn client version. Pre and live runs do not take that
lock.

`deploy:dev` refuses to migrate or deploy unless this workflow runs it on `dev`
with `--phase=migrate` or `--phase=workers`. To check a build locally, use:

```bash
npm --workspace @21n/account-service run deploy:dev -- --dry-run
```

These checks live in the checked-out code. A re-run of a workflow run from
before they existed uses its original workflow and scripts, and anyone holding
the dev Cloudflare token can call Wrangler directly. Closing both needs a
credential cutover, which has not been done. Each step needs separate owner
approval, in this order:

1. Create a new dev Cloudflare token for CI and store it under a new secret name
   in the `dev` GitHub environment, limited to the `dev` branch. Give it every
   permission the workflows that read `CLOUDFLARE_DEV_API_TOKEN` use: the Worker
   deploy permissions under [Deployments](#deployments), Workers Routes edit for
   Frontend Cloudflare Routes, and D1 edit for Debug Sink Deploy.
2. Merge a change that points all of those workflows at the new name. Before
   going on, verify one coordinated rollout, one dev route sync and one debug
   sink deploy with the new token.
3. Delete the old GitHub secret and revoke the old token in Cloudflare. Old runs
   then have no working credential.
4. Decide who may still write Workers in the 21n-dev account. `dev:worker:*` and
   `placements:backfill` run `wrangler dev --remote`, which uploads a preview
   Worker, so their token or `wrangler login` session can probably also deploy.
   Remove Workers edit access from every other member and token. The remaining
   holders can still bypass this workflow until local remote development moves to
   a separate account.

The cutover does not cover the databases. Anyone holding a dev database URL can
still run a migration script directly, so do not use those URLs for migrations
that the workflow applies. Apply FileFn migrations for each region through
[`region:setup --migrate`](#set-up-filefn-in-one-region) before rollout.

After the rollout, reload tabs opened on the older build and verify **Set
password** in each product. A stale tab can still receive HTTP 409 until it
loads the CSRF-capable client.

## Route Setup

Custom-domain Worker routes are one-time zone infrastructure. They need a token
with zone Workers Routes permissions on every product domain zone and are
managed separately:

```bash
npm --workspace @21n/account-service run routes:dev
npm --workspace @21n/account-service run routes:pre
npm --workspace @21n/account-service run routes:live
```

Token precedence:

1. `CLOUDFLARE_ROUTES_TOKEN`
2. `CLOUDFLARE_USER_TOKEN`
3. `CLOUDFLARE_API_TOKEN`

The route script resolves the Cloudflare zone for each product domain in
`config/environments.json`. You can optionally provide zone IDs explicitly with
environment variables like `CLOUDFLARE_ZONE_ID_NUCLEUM_APP`,
`CLOUDFLARE_ZONE_ID_MEMOTRON_APP`, and `CLOUDFLARE_ZONE_ID_POINTRON_APP`.
`CLOUDFLARE_ZONE_ID` is only used as the fallback for the canonical
`nucleum.app` account domain.

Environments with `hosts.zoneName` (dev: `21n.dev`) route every product host
through that zone; `hosts.zoneId` pins the zone ID so the lookup cannot pick a
same-named zone in another account.

Each product account hostname also needs DNS in its Cloudflare zone to be
proxied by Cloudflare. For example, `account-insouth-pre.memotron.app` must
resolve through the `memotron.app` zone, and `memotron-account-insouth.21n.dev`
through the `21n.dev` zone in 21n-dev, before the Worker route can serve it.

Normal CI deploys do not need route permissions once routes exist.

## WAF Exceptions

Account browser auth routes can trip Cloudflare managed WAF anomaly rule
`949110: Inbound Anomaly Score Exceeded`, especially OAuth callbacks, session
checks, and region lookups following redirects. Sync path-scoped exceptions
separately from Worker deploys:

```bash
npm --workspace @21n/account-service run waf:dev -- --regions=insouth --products=nucleum
npm --workspace @21n/account-service run waf:pre
npm --workspace @21n/account-service run waf:live
```

The exception applies only to configured account hosts, browser auth methods,
and the `/auth/` namespace. It skips only the managed rule configured there;
other WAF rules and non-auth account routes remain unchanged. Provide a token
with zone read and zone WAF write access through `CLOUDFLARE_WAF_TOKEN`, or via
the route-token fallback variables.

## iOS Endpoint Switching

The iOS native layer reads `NUCLEUS_APP_ENVIRONMENT`, `NUCLEUS_PRODUCT`, and
`NUCLEUS_ACCOUNT_DOMAIN` from Xcode build settings. The web bundle inside
`www/` also needs to be generated for the same environment because Vite bakes
mode-specific values at build time.

From repo root, generate app web bundles for the target environment:

```bash
npm run build:ios:local
npm run build:ios:dev
npm run build:ios:pre
npm run build:ios:live
```

Or generate only one product:

```bash
npm run build:ios:nucleum:dev
npm run build:ios:memotron:dev
npm run build:ios:pointron:dev
```
