# Interfaces edge

A Cloudflare Worker that serves each app's stable MCP and API URLs and forwards
every request to the caller's home region.

| Host (live) | Serves | Forwards to |
| --- | --- | --- |
| `mcp.<app domain>` | `/mcp` (and `/mcp/<app>`) | `https://account-<region>.<app domain>/mcp/<app>` |
| `api.<app domain>` | `/v1/<app>/...` | the same path on `https://account-<region>.<app domain>` |

## Routing

- **Metadata** is answered at the edge without a token:
  `/.well-known/oauth-protected-resource` and its resource-suffixed form
  (`/mcp` or `/v1/<app>`), naming the stable URL. No authorization server is
  listed until OAuth for remote MCP ships.
- **No Bearer token**: a 401 whose `WWW-Authenticate` points at that metadata.
  CORS preflights go to the first region, since every region answers them alike.
- **A token whose `iss` is a region's account origin** (a JWT) goes to that
  region only.
- **Any other token** (a personal access token) goes to the region the colo
  last saw accept it (Cache API, one hour, keyed by the token's SHA-256), else
  to each region in config order until one does not answer with a 401 Bearer
  challenge. A token lives in one region and regions reject unknown tokens
  before doing any work, so trying another region has no side effects. A
  server error from a region is returned unless another region accepts the
  token. Only a success or a missing-scope 403 is cached, because other 4xx
  answers can come before authentication.

Request headers are kept except `Cookie`; bodies over 4 MiB are refused (413)
because the edge buffers them to resend. Regional Bearer challenges get the
stable `resource_metadata` added.

## Config

`config/edge.json` holds the stable host templates per environment; regions
and regional account origins come from `services/account/config/environments.json`.

```sh
npm --workspace @21n/interfaces-edge run config -- live              # .wrangler/wrangler.live.toml
npm --workspace @21n/interfaces-edge run config -- live --with-routes
```

DNS, routes and the first deploy are tracked in TIDY-590.
