# Interfaces edge

A Cloudflare Worker that serves each app's stable MCP and API URLs and sends
every request to the caller's home region.

| Host (live) | Serves |
| --- | --- |
| `mcp.<app domain>` | `/mcp/<app>` |
| `api.<app domain>` | `/v1/<app>` and every path under it |

## Routing

AuthFn's canonical gateway (`createAuthFnCanonicalGateway`) routes each
request. It looks up the SHA-256 of the bearer token in the credential
placement index, then the user's home region in the identity placement
directory. The account service writes both to its `AUTHFN_REGION_LOOKUP`
store. The request goes to that region only, with its `Authorization` header
and a signed routing assertion, and the region verifies both. The edge never
decodes a token and never asks a region where one lives.

The edge drops cookies. A region is reached through a service binding
(`ACCOUNT_<REGION>`) because the account hosts are Worker routes in the same
zones, which a Worker's own `fetch` skips.

The edge answers these itself, with the regions' CORS headers:

| Status | Code | When |
| --- | --- | --- |
| 200 | | Protected resource metadata (`/.well-known/oauth-protected-resource`, alone or followed by a served path). It names the stable URL. No authorization server is listed until OAuth ships (TIDY-588). |
| 204, 403 | | A CORS preflight from an allowed origin, or from any other |
| 401 | `unauthenticated` | No token, or one without a placement |
| 404, 405 | `not_found`, `method_not_allowed` | A path the host does not serve, or a metadata request other than GET |
| 408, 413 | `request_timeout`, `body_too_large` | A body that is too slow or over the limit (65,536 bytes for the API, 4 MiB for MCP, where the region applies its own lower limit) |
| 502 | `region_refused` | The region refused the routing assertion: check that both sides have the same keyring |
| 503 | `region_unavailable`, `unavailable` | The home region is down, or the stores or keyring are unavailable. Has `Retry-After`. No other region is tried. |
| 504 | `region_timeout` | The region took over 60 seconds |

A user who moves region is followed: the old region reports the new placement
before it runs anything and the gateway retries once. A Bearer challenge in a
region's 401 or 403 is rebuilt to point at the stable metadata. A 403 without
one, such as for a record the token may not reach, gets an `access_denied`
challenge and keeps its body.

## Config

`config/edge.json` lists the apps and their stable host names per environment. Regions,
account origins, Worker names and allowed origins come from
`services/account/config/environments.json`.

```sh
npm --workspace @21n/interfaces-edge run config -- dev               # .wrangler/wrangler.dev.deploy.toml
npm --workspace @21n/interfaces-edge run config -- dev --with-routes
```

Dev needs `ACCOUNT_DEV_SECRETS_STORE_ID` in the environment; the command stops
without it.

The live `api.<app domain>` hosts already serve the legacy product API, so
only `/v1/<app>*` and the metadata paths are routed to the edge there.

## Turning it on

DNS, routes, secrets, the placement backfill and the first deploy are tracked
in TIDY-590.

The regions switch last. Once a region is in gateway mode it refuses `/mcp`
and `/v1` requests that did not come through the edge.

1. In a local checkout, set `interfacesRouting` to `gateway` for the
   environment in `services/account/config/environments.json`. **Do not merge
   this yet:** a push to `dev` deploys the dev regions, and a
   `backend-<env>-*` tag deploys pre or live with whatever is merged.
2. In that checkout, add `INTERFACES_ROUTING_KEYRING` to
   `services/account/.env.<env>`, next to the environment's other secrets. It
   is JSON, `{"active":{"keyId":"...","secret":"..."}}`, with a random secret
   of at least 32 bytes. Then run
   `npm --workspace @21n/account-service run secrets:sync:<env>`, which stores
   it as `NUCLEUS_ACCOUNT_<ENV>_INTERFACES_ROUTING_KEYRING`.
3. Once every region runs a release that writes placements, backfill the
   existing users and tokens of **each region**; see
   [AuthFn placement backfill](../account/README.md#authfn-placement-backfill).
   A token without a placement gets a 401 from the edge.
4. Deploy the edge with its routes. For each app, make an authenticated MCP
   and API request to the stable URLs with a token from every region. The
   regions still ignore the assertion, so clients on a regional URL keep
   working.
5. Move every client off the regional `/mcp` and `/v1` URLs. They stop working
   in the next step.
6. Merge the config change. The dev regions deploy on that merge; pre and live
   deploy from a new `backend-<env>-*` tag, which must contain it. Regions
   deploy one after another, so check that all of them finished.
7. Repeat the requests from step 4, and check that each region refuses a
   direct one.

To rotate the key, first add the new one to `previous` so every region accepts
it, then make it `active` and keep the old one in `previous` until requests
signed with it have expired. Store each change with
`npm --workspace @21n/account-service run secrets:sync:<env> -- --replace`:
without `--replace` the sync leaves an existing entry as it is. The flag
replaces every secret of the environment, so check that the other values in
the local env files are current first.
