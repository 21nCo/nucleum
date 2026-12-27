import type { Hono } from "hono";
import { cors } from "hono/cors";

/**
 * Registers the account service's CORS policy: credentialed calls from the
 * allowed origins, and a 403 for a preflight from any other. The interfaces
 * edge registers it too, so the answers it makes itself carry the same
 * headers as a region's. Without origins nothing is registered.
 */
export function registerAccountCors(app: Hono, corsOrigins: readonly string[]): void {
  if (corsOrigins.length === 0) return;
  app.use("*", async (c, next) => {
    const origin = c.req.header("origin");
    const isAllowedOrigin = !origin || corsOrigins.includes(origin);
    if (!isAllowedOrigin && c.req.method === "OPTIONS") {
      return c.body(null, 403);
    }
    await next();
    if (!isAllowedOrigin) {
      c.res.headers.delete("access-control-allow-credentials");
    }
    return undefined;
  });
  app.use(
    "*",
    cors({
      origin: (origin) => (corsOrigins.includes(origin) ? origin : null),
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: [
        "content-type",
        "authorization",
        "x-authfn-csrf",
        "x-request-id",
        "x-datafn-client-id",
        "x-datafn-mutation-id",
        "x-datafn-public-link-token",
        "x-datafn-schema-hash",
        "x-datafn-sync-cursor",
        "x-filefn-client-version",
        "x-idempotency-key",
        "x-nucleum-account",
        "x-nucleum-signed-in",
        "idempotency-key",
        "x-upload-session-token",
        "mcp-protocol-version"
      ],
      exposeHeaders: [
        "x-request-id",
        "server-timing",
        "x-account-db-call-count",
        "x-account-db-duration-ms",
        "x-account-db-max-duration-ms",
        "x-account-cache-call-count",
        "x-account-cache-duration-ms",
        "x-account-lookup-call-count",
        "x-account-lookup-duration-ms",
        "x-account-region",
        "x-account-worker-colo",
        "x-datafn-region",
        "content-disposition",
        "content-range",
        "etag",
        "location",
        "idempotent-replayed",
        "www-authenticate",
        "allow",
        "retry-after"
      ],
      credentials: true,
      maxAge: 600
    })
  );
}
