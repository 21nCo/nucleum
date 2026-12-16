import type { CaptureResult } from "posthog-js";
import { stringify } from "@21n/shared-utils/json.utils";
import { redactOAuthValue } from "@superfunctions/oauth-core/redaction";

/** URL parameters masked by the SDK itself before it builds a URL property. */
export const SENSITIVE_URL_PARAMETERS = [
  "token",
  "code",
  "state",
  "access_token",
  "refresh_token",
  "id_token"
];

const REDACTED = "[redacted]";
const MAX_DEPTH = 64;
const SENSITIVE_ROUTE = /^\/+(?:share|oauth)(?:\/|$)/i;
const REDACTION_OPTIONS = {
  maxDepth: MAX_DEPTH,
  redactionMarker: REDACTED
};
const RELATIVE_URL_BASE = "https://telemetry.invalid";
const URL_START = /^(?:https?:\/\/|\/(?!\/)|\/\/[^/])/i;
const URL_IN_TEXT =
  /\bhttps?:\/\/[^\s"'<>\\]+|(?<![\w/])\/[^\s"'<>\\?#]*[?#][^\s"'<>\\]*/gi;
const EXTRA_CREDENTIAL_FIELDS = new Set([
  "code",
  "oauthcode",
  "oauthstate",
  "authtoken",
  "otp",
  "passwd",
  "setcookie"
]);
const AUTH_SCHEME_VALUE = /\b(Bearer|Basic)(\s+)[\w.~+/=-]+/gi;
const FIELD_PREFIX = /\b([a-z][\w-]*)(?:\\?["'])?\s*[:=]\s*/gi;
const FIELD_VALUE =
  /\\"[^\r\n]*?(?:(?<!\\)\\"|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&,;{}"'\\]+/my;

/** Interaction events; never sent when recorded on a sensitive route. */
const INTERACTION_EVENTS = new Set([
  "$autocapture",
  "$rageclick",
  "$dead_click",
  "$copy_autocapture"
]);
/** rrweb FullSnapshot and IncrementalSnapshot data, compressed and masked by replay. */
const RRWEB_DOM_EVENT_TYPES = new Set([2, 3]);
/** Top-level properties the SDK owns: the project key travels as `token`. */
const SDK_OWNED_PROPERTIES = new Set(["token"]);

/**
 * True for public-link and OAuth callback routes, whose URLs carry
 * credentials. Matches the route SvelteKit resolves, so `/%73hare` counts as
 * `/share`; a path that cannot be decoded counts as sensitive.
 */
export function isSensitiveCapturePath(pathname: unknown) {
  if (typeof pathname !== "string") return false;
  const route = resolveRoutePath(pathname);
  return route === null || SENSITIVE_ROUTE.test(route);
}

/** Redacts capture properties, including the input shapes tracked by SFNS-482. */
export function redactSensitiveValue(value: unknown): unknown {
  const redacted = redactOAuthValue(
    prepareCaptureValue(value, 0),
    REDACTION_OPTIONS
  );
  return restoreUrlMarkers(redacted);
}

/** Converts an `errorLog` event detail into a redacted exception payload. */
export function resolveRedactedErrorPayload(detail: any): Error | string {
  const value = detail?.message || detail?.error;
  if (!value) return "Error";
  try {
    const redacted = redactSensitiveValue(value);
    if (value instanceof Error) {
      const fields = redacted as {
        name: string;
        message: string;
        stack?: string;
      };
      const error = new Error(fields.message);
      error.name = fields.name;
      error.stack = fields.stack;
      return error;
    }
    return typeof redacted === "string"
      ? redacted
      : (stringify(redacted) ?? "Error");
  } catch {
    return "Error";
  }
}

/**
 * Creates the PostHog filters. `noteRoute` records when the app enters and
 * leaves a sensitive route, so data recorded there is dropped even when the
 * SDK sends it after navigation. The spans live as long as the page, and so
 * outlive every in-memory SDK buffer and retry queue that could still hold a
 * record from them; they are a pair of numbers per visit.
 */
export function createPosthogCaptureFilter(now: () => number = Date.now) {
  const spans: Array<{ start: number; end: number }> = [];
  let activeSince: number | null = null;

  function noteRoute(pathname: string) {
    const isSensitive = isSensitiveCapturePath(pathname);
    if (isSensitive && activeSince === null) activeSince = now();
    if (!isSensitive && activeSince !== null) {
      spans.push({ start: activeSince, end: now() });
      activeSince = null;
    }
  }

  function wasSensitiveAt(time: unknown) {
    const ms = time instanceof Date ? time.getTime() : time;
    if (typeof ms !== "number" || !Number.isFinite(ms)) return false;
    if (activeSince !== null && ms >= activeSince) return true;
    return spans.some((span) => ms >= span.start && ms <= span.end);
  }

  function isOnSensitiveRoute() {
    return (
      activeSince !== null ||
      isSensitiveCapturePath(globalThis.location?.pathname)
    );
  }

  function wasRecordedOnSensitiveRoute(event: CaptureResult) {
    const properties = event.properties ?? {};
    return (
      isOnSensitiveRoute() ||
      wasSensitiveAt(event.timestamp) ||
      isSensitiveCapturePath(properties.$pathname) ||
      isSensitiveUrl(properties.$current_url)
    );
  }

  function filterSnapshotData(items: unknown[]) {
    return items.filter((item) => {
      if (!isPlainRecord(item)) return false;
      const data = item.data as Record<string, any> | undefined;
      return !(
        wasSensitiveAt(item.timestamp) ||
        isSensitiveUrl(data?.href) ||
        isSensitiveUrl(data?.payload?.href)
      );
    });
  }

  function redactSnapshotItem(item: unknown) {
    const type = (item as { type?: unknown }).type;
    if (typeof type === "number" && RRWEB_DOM_EVENT_TYPES.has(type))
      return item;
    return redactSensitiveValue(item);
  }

  function filterHeatmapData(data: unknown) {
    if (!isPlainRecord(data)) return undefined;
    const kept = Object.entries(data).filter(([url]) => !isSensitiveUrl(url));
    if (!kept.length) return undefined;
    return redactSensitiveValue(Object.fromEntries(kept));
  }

  function redactProperties(properties: Record<string, unknown>) {
    const ordinary = Object.entries(properties).filter(
      ([key]) =>
        !SDK_OWNED_PROPERTIES.has(key) &&
        key !== "$snapshot_data" &&
        key !== "$heatmap_data"
    );
    const result = redactSensitiveValue(Object.fromEntries(ordinary)) as Record<
      string,
      unknown
    >;
    const snapshot = properties.$snapshot_data;
    if (Array.isArray(snapshot)) {
      result.$snapshot_data =
        filterSnapshotData(snapshot).map(redactSnapshotItem);
    }
    const heatmap = filterHeatmapData(properties.$heatmap_data);
    if (heatmap) result.$heatmap_data = heatmap;
    for (const key of SDK_OWNED_PROPERTIES) {
      if (Object.hasOwn(properties, key)) result[key] = properties[key];
    }
    return result;
  }

  /**
   * PostHog `before_send`: drops interaction and replay data recorded on
   * sensitive routes and redacts credentials from every remaining key and value.
   */
  function beforeSend(event: CaptureResult | null): CaptureResult | null {
    if (!event) return null;
    if (
      INTERACTION_EVENTS.has(event.event) &&
      wasRecordedOnSensitiveRoute(event)
    )
      return null;
    if (event.event === "$snapshot" && isOnSensitiveRoute()) return null;
    try {
      const properties = redactProperties(event.properties ?? {});
      if (event.event === "$snapshot") {
        const data = properties.$snapshot_data;
        if (!Array.isArray(data) || !data.length) return null;
      }
      if (event.event === "$$heatmap" && !properties.$heatmap_data) return null;
      const redacted: CaptureResult = { ...event, properties };
      if (event.$set) redacted.$set = redactSensitiveValue(event.$set) as any;
      if (event.$set_once)
        redacted.$set_once = redactSensitiveValue(event.$set_once) as any;
      return redacted;
    } catch {
      return null;
    }
  }

  return { beforeSend, noteRoute, isOnSensitiveRoute };
}

export type PosthogCaptureFilter = ReturnType<
  typeof createPosthogCaptureFilter
>;

/**
 * Prepares shapes oauth-core 0.2.2 does not cover and sanitizes URL-valued
 * object keys. The shared redactor handles generic fields and object values.
 */
function prepareCaptureValue(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) throw new Error("Payload too deep to redact");
  if (typeof value === "string") return prepareCaptureText(value);
  if (value instanceof URL) return redactCaptureUrl(value.href);
  if (Array.isArray(value))
    return value.map((entry) => prepareCaptureValue(entry, depth + 1));
  if (!isPlainRecord(value)) return value;
  const fields = Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      prepareCaptureText(key),
      isExtraCredentialField(key)
        ? REDACTED
        : prepareCaptureValue(entry, depth + 1)
    ])
  );
  if (!(value instanceof Error)) return fields;
  const error = new Error(prepareCaptureText(value.message));
  error.name = prepareCaptureText(value.name);
  error.stack = value.stack && prepareCaptureText(value.stack);
  return Object.defineProperties(
    error,
    Object.getOwnPropertyDescriptors(fields)
  );
}

function isExtraCredentialField(key: string) {
  return EXTRA_CREDENTIAL_FIELDS.has(key.toLowerCase().replace(/[-_]/g, ""));
}

/** Handles relative and encoded redirects before delegating URL sanitization. */
function redactCaptureUrl(candidate: string, depth = 0): string {
  if (depth > 8) return REDACTED;
  const relative = candidate.startsWith("/");
  const url = new URL(candidate, RELATIVE_URL_BASE);
  const params = new URLSearchParams();
  let changed = false;
  for (const [key, value] of url.searchParams) {
    const sanitized = isExtraCredentialField(key)
      ? REDACTED
      : redactRedirect(value, depth);
    params.append(key, sanitized);
    changed ||= sanitized !== value;
  }
  if (changed) url.search = params.toString();
  const sanitized = redactOAuthValue(url, REDACTION_OPTIONS) as string;
  if (candidate.startsWith("//")) return sanitized.slice(url.protocol.length);
  return relative ? sanitized.slice(RELATIVE_URL_BASE.length) : sanitized;
}

function redactRedirect(value: string, depth: number): string {
  if (URL_START.test(value)) return redactCaptureUrl(value, depth + 1);
  if (!/^(?:%[0-9a-f]{2}|https?%)/i.test(value)) return value;
  if (depth >= 8) return REDACTED;
  try {
    const decoded = decodeURIComponent(value);
    const sanitized = redactRedirect(decoded, depth + 1);
    return sanitized === decoded ? value : encodeURIComponent(sanitized);
  } catch {
    return REDACTED;
  }
}

/** Covers credential assignments nested in text, including escaped quotes. */
function prepareCaptureText(text: string) {
  const prepared = text
    .replace(URL_IN_TEXT, (candidate) => {
      try {
        return redactCaptureUrl(candidate);
      } catch {
        return REDACTED;
      }
    })
    .replace(AUTH_SCHEME_VALUE, `$1$2${REDACTED}`);
  const fields = new RegExp(FIELD_PREFIX);
  const values = new RegExp(FIELD_VALUE);
  let offset = 0;
  let result = "";
  for (
    let field = fields.exec(prepared);
    field;
    field = fields.exec(prepared)
  ) {
    const key = field[1];
    const sharedFields = redactOAuthValue(
      { [key]: true },
      REDACTION_OPTIONS
    ) as Record<string, unknown>;
    if (!isExtraCredentialField(key) && sharedFields[key] !== REDACTED)
      continue;
    values.lastIndex = fields.lastIndex;
    const match = values.exec(prepared);
    if (!match) continue;
    const value = match[0];
    const escapedQuote = String.raw`\"`;
    const quote = value.startsWith(escapedQuote)
      ? escapedQuote
      : /^["']/.test(value)
        ? value[0]
        : "";
    result += prepared.slice(offset, match.index) + quote + REDACTED + quote;
    offset = fields.lastIndex = values.lastIndex;
  }
  return result + prepared.slice(offset);
}

/** Keeps the original display marker in stored URLs and heatmap keys. */
function restoreUrlMarkers(value: unknown): unknown {
  const restore = (text: string) =>
    text.replaceAll("=%5Bredacted%5D", `=${REDACTED}`);
  if (typeof value === "string") return restore(value);
  if (Array.isArray(value)) return value.map(restoreUrlMarkers);
  if (!isPlainRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      restore(key),
      restoreUrlMarkers(entry)
    ])
  );
}

/** Decodes a pathname as SvelteKit routes it, or returns null when it is malformed. */
function resolveRoutePath(pathname: string) {
  try {
    return pathname.split("%25").map(decodeURI).join("%25");
  } catch {
    return null;
  }
}

function isSensitiveUrl(value: unknown) {
  if (typeof value !== "string") return false;
  try {
    return isSensitiveCapturePath(new URL(value, "https://x.invalid").pathname);
  } catch {
    return false;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}
