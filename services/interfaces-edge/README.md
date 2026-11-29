# Interfaces edge

A Cloudflare Worker that serves each app's stable MCP and API URLs and forwards
every request to the caller's home region.

| Host (live) | Serves | Forwards to |
| --- | --- | --- |
| `mcp.<app domain>` | `/mcp` (and `/mcp/<app>`) | `https://account-<region>.<app domain>/mcp/<app>` |
| `api.<app domain>` | `/v1/<app>/...` | the same path on `https://account-<region>.<app domain>` |

## Routing

- **Metadata** is answered at the edge without a token:
  `/.well-known/oauth-protected-resource/<resource>` for each resource
  (`/mcp` and `/mcp/<app>` on the MCP host, `/v1/<app>` and every path under
  it on the API host), naming that stable URL as `resource`, and the bare
  `/.well-known/oauth-protected-resource` for the first of them. No
  authorization server is listed until OAuth for remote MCP ships.
- **CORS preflights and requests without a Bearer token** go to the first
  region that answers without a server error (every region answers them
  alike: CORS headers, the 401 challenge, 405 for a method the endpoint does
  not serve); a region that fails or answers 5xx is skipped. They never use
  the region lookup or its cache.
- **A token whose `iss` is a region's account origin** (a JWT) goes to that
  region only.
- **Any other token** (a personal access token) goes to the region the colo
  last saw accept it (Cache API, one hour, keyed by the token's SHA-256), else
  to each region in config order until one does not answer with a 401 Bearer
  challenge. A token lives in one region and regions reject unknown tokens
  before doing any work, so trying another region has no side effects. A
  server error or a 429 from a region is returned only if no later region
  accepts the token, and is never cached; one from the token's issuer or
  cached region is returned as is. Only a success or a missing-scope 403 is
  cached, because other 4xx answers can come before authentication. A region
  that has not answered within 5 seconds is left pending, never resent or
  aborted (it may be the token's home, already serving the request), while
  the next region is asked. An answer that proves the token is used as soon
  as it arrives; any other answer waits for the regions before it, so the
  configured order still decides which answer or retryable failure is
  returned. The lookup waits 30 seconds in all; if a region is still pending
  then, the answer is a 504, never a 401. Pending attempts and cache writes
  are kept running through `ctx.waitUntil`, late answers are discarded, and
  the cache read waits at most 1 second. A slow cached region stays cached
  unless it rejects the token or another region accepts it.

Every forwarded request keeps its method, path, query, headers (except
`Cookie`, so `Authorization` and `CF-Connecting-IP` reach the region) and
body; bodies over 4 MiB are refused (413) because the edge buffers them to
resend. Regional Bearer challenges get the stable `resource_metadata` of the
requested path, whose metadata names that exact URL as `resource`. A URL with
a query, or an API path with an empty, dot or undecodable segment, has no metadata that
names it exactly (RFC 9728 §3.3), so its challenge carries no
`resource_metadata` (a regional one is removed), and such paths get no
metadata document.

## Transport

The account hosts are Worker routes in the same zones as the stable hosts,
and a Worker's `fetch` to a host in its own zone goes to the origin without
running the Worker routed there. So each region's account Worker
(`nucleus-account-<env>-<region>`) is a service binding (`ACCOUNT_<REGION>`),
and the edge sends the request, addressed to the regional account origin,
through it. The Worker answers 503 if its config names a binding it lacks.

## Config

`config/edge.json` holds the stable host templates per environment; regions,
regional account origins and account Worker names come from
`services/account/config/environments.json`.

Routes: the MCP host is new, so `mcp.<app domain>/*` goes to the edge. The
live `api.<app domain>` hosts already serve the legacy product API (such as
`/account/n/action` and `/oauth/<provider>`), so only `/v1/<app>`,
`/v1/<app>/*`, the bare metadata path and the metadata of `/v1/<app>` and
the paths under it are routed to the edge.

```sh
npm --workspace @21n/interfaces-edge run config -- live              # .wrangler/wrangler.live.toml
npm --workspace @21n/interfaces-edge run config -- live --with-routes
```

DNS, routes and the first deploy are tracked in TIDY-590.
