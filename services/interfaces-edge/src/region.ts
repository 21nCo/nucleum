/**
 * Remembers which region accepted a token, keyed by the token's SHA-256 so the
 * token itself is never stored.
 */
export interface RegionCache {
  get(key: string): Promise<string | null>;
  put(key: string, regionId: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** The token of a `Bearer` authorization header, or null for any other or no header. */
export function bearerToken(request: Request): string | null {
  const match = /^bearer\s+(\S+)$/i.exec(request.headers.get('authorization')?.trim() ?? '');
  return match ? match[1] : null;
}

/**
 * The region whose account origin issued a JWT-shaped token (its `iss`
 * claim), or null for an opaque token such as a personal access token, an
 * unparseable one or an issuer that is not a configured region. The claim is
 * not verified here: it only picks the region, which verifies the token, and
 * only configured regions can be picked.
 */
export function issuerRegion(token: string, issuers: ReadonlyMap<string, string>): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(decodeBase64Url(parts[1])) as { iss?: unknown } | null;
    if (typeof payload?.iss !== 'string') return null;
    return issuers.get(new URL(payload.iss).origin) ?? null;
  } catch {
    return null;
  }
}

/** The cache key of a token: its SHA-256 as lowercase hex. */
export async function tokenCacheKey(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function decodeBase64Url(value: string): string {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}
