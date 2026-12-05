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
- **A request with a token** waits at most 60 seconds for the region's
  answer; past that the edge answers 504 `region_timeout` (the request may
  have been processed) and the attempt keeps running, never aborted or resent.
- **Any other token** (a personal access token) is sent once, to its home
  region: the region the colo last saw prove it (Cache API, one hour, keyed by
  the token's SHA-256; the read waits at most 1 second), else the region whose
  token probe proves it. The probe is an MCP `ping` to `/mcp/<app>` carrying
  only the token, `Origin` and `CF-Connecting-IP`: a region authenticates the
  token on that POST before anything else, answering 401 Bearer for a token
  it does not hold, and then answers `ping` without other work (the home
  region records the token's last use, as any authenticated call does). The
  regional MCP route answers with JSON (`enableJsonResponse`). Each probe
  ends as exactly one of:
  - **proof**: a 2xx with media type `application/json` whose whole body, at
    most 64 KiB counted in bytes and finished within the probe deadline, parses
    once as the `ping`'s JSON-RPC success (`jsonrpc` 2.0, matching id, an
    object `result`, no `error`); or a 403 with a single Bearer challenge
    whose only `error` parameter is `insufficient_scope`;
  - **rejection**: a 401 Bearer;
  - **failure**: a 5xx, a 429, or headers or a body that do not finish within
    5 seconds of sending the probe;
  - **inconclusive**: anything else, such as a routing 404, 400, 405, 406 or
    415 from a region without the MCP route, an SSE or other non-JSON 2xx, a
    body over 64 KiB, or a malformed, repeated or second challenge.

  Every region is probed at once and the first proof picks the region. Only a
  proof picks or caches a region. A token lives in one region, so no request
  runs in two.
  - The cached region's answer is returned as is (a server error or a 429
    too, as it may have served the request) unless it is a 401 Bearer
    rejection, which a region gives before any work; then the other regions
    are probed. If it has not answered within 5 seconds, the other regions
    are probed meanwhile; only one that proves the token shows the entry is
    stale (the cached region will reject the token before any work), so it
    gets the request and the cache entry. Otherwise the edge keeps waiting
    for the cached region's answer and leaves the cache as it is.
  - Without a proof, the candidates are the regions whose probe failed or was
    inconclusive (the cached region is never probed, so one that rejected is
    never a candidate), and nothing is cached:

    | Candidates | Answer |
    | --- | --- |
    | none (every region rejected) | the cached region's 401, else the request goes once to the first region, which rejects it before any work, for its 401 or routing answer (404, 405 with `Allow`, 400, with its CORS headers) |
    | one | the request goes once to that region, the only one that may hold the token (for example a home whose `ping` took over 5 seconds), and its answer is returned as is |
    | two or more | the request goes nowhere; the first probe failure in config order is returned as the region gave it (status, `Retry-After`, CORS headers, as the probe carried `Origin`; a 504 for a probe that timed out), else a 503 `region_unknown` with `Retry-After: 5` |

    The lookup therefore needs every region to serve `/mcp/<app>`: during a
    staggered rollout two regions without it give a 503, never a misrouted
    request.
  - A lookup makes one cache write, in the background through `ctx.waitUntil`:
    the proving region, or a delete when the cached region rejected the token
    and no region proved it. Unused probe answers are discarded.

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
