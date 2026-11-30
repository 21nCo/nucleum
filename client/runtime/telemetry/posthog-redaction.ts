import type { CaptureResult } from "posthog-js";
import { stringify } from "@21n/shared-utils/json.utils";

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
const SENSITIVE_EXACT_NAMES = new Set([
  "code",
  "state",
  "otp",
  "authorization",
  "cookie",
  "setcookie",
  "bearer"
]);
const SENSITIVE_NAME_SUFFIXES = [
  "token",
  "secret",
  "password",
  "passwd",
  "apikey",
  "credential",
  "credentials",
  "authorization",
  "cookie"
];
const ABSOLUTE_URL_FRAGMENT = /(\bhttps?:\/\/[^\s"'<>#\\]*)#[^\s"'<>\\]*/gi;
const AUTH_SCHEME_VALUE = /\b(Bearer|Basic)(\s+)[\w.~+/=-]+/gi;
const PARAMETER_SEPARATOR = String.raw`(^|[?&#;\s,(]|%3F|%26|%23)`;
const PARAMETER_NAME = String.raw`(?:(?!%3F|%26|%23|%3D)[^=&#?;\s"'<>\\])+?`;
const PARAMETER_PATTERN = String.raw`${PARAMETER_SEPARATOR}(${PARAMETER_NAME})(=|%3D)([^&#\s"'<>\\]*)`;
const QUOTED_FIELD_PATTERN = String.raw`(\\?")([^"\\]{1,80})(\\?"\s*:\s*\\?")([^"\\]*)`;
const UNQUOTED_FIELD_PATTERN = String.raw`(^|[\s,{(])([A-Za-z_$][\w$-]{0,79})(\s*:\s*)([^\s,;"'}\])]+)`;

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

/** True for a field or parameter name that holds a credential, in any case or naming style. */
export function isSensitiveFieldName(name: string) {
  const normalized = decodeName(name)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (!normalized) return false;
  return (
    SENSITIVE_EXACT_NAMES.has(normalized) ||
    SENSITIVE_NAME_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
  );
}

/** Removes URL fragments, credential parameters, credential fields and auth header values from text. */
export function redactSensitiveText(text: string): string {
  return redactParameters(
    text
      .replace(ABSOLUTE_URL_FRAGMENT, "$1")
      .replace(AUTH_SCHEME_VALUE, `$1$2${REDACTED}`)
      .replace(new RegExp(QUOTED_FIELD_PATTERN, "g"), (match, ...groups) =>
        isSensitiveFieldName(groups[1])
          ? `${groups[0]}${groups[1]}${groups[2]}${REDACTED}`
          : match
      )
      .replace(new RegExp(UNQUOTED_FIELD_PATTERN, "g"), (match, ...groups) =>
        isSensitiveFieldName(groups[1])
          ? `${groups[0]}${groups[1]}${groups[2]}${REDACTED}`
          : match
      )
  );
}

/** Returns a copy of `value` with credential fields replaced and every string and key redacted. */
export function redactSensitiveValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new Error("Payload too deep to redact");
  if (typeof value === "string") return redactSensitiveText(value);
  if (value instanceof Error) return redactError(value);
  if (Array.isArray(value))
    return value.map((entry) => redactSensitiveValue(entry, depth + 1));
  if (!isPlainRecord(value)) return value;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    result[redactSensitiveText(key)] = isSensitiveFieldName(key)
      ? REDACTED
      : redactSensitiveValue(entry, depth + 1);
  }
  return result;
}

/** Converts an `errorLog` event detail into a redacted exception payload. */
export function resolveRedactedErrorPayload(detail: any): Error | string {
  const message = detail?.message;
  if (typeof message === "string") return redactSensitiveText(message);
  if (message) return stringifyRedacted(message);
  const error = detail?.error;
  if (error instanceof Error) return redactError(error);
  if (typeof error === "string") return redactSensitiveText(error);
  if (error) return stringifyRedacted(error);
  return "Error";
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
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(properties)) {
      if (key === "$snapshot_data" && Array.isArray(entry)) {
        result[key] = filterSnapshotData(entry).map(redactSnapshotItem);
      } else if (key === "$heatmap_data") {
        const heatmap = filterHeatmapData(entry);
        if (heatmap) result[key] = heatmap;
      } else if (SDK_OWNED_PROPERTIES.has(key)) {
        result[key] = entry;
      } else {
        result[redactSensitiveText(key)] = isSensitiveFieldName(key)
          ? REDACTED
          : redactSensitiveValue(entry);
      }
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

function redactParameters(text: string, depth = 0): string {
  if (depth > 8) return text;
  return text.replace(
    new RegExp(PARAMETER_PATTERN, "gi"),
    (_match, separator: string, name: string, equals: string, value: string) =>
      isSensitiveFieldName(name)
        ? `${separator}${name}${equals}${REDACTED}`
        : `${separator}${name}${equals}${redactParameters(value, depth + 1)}`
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

function decodeName(name: string) {
  let decoded = name;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      break;
    }
  }
  return decoded;
}

function redactError(error: Error) {
  const redacted = new Error(redactSensitiveText(error.message));
  redacted.name = error.name;
  redacted.stack = error.stack && redactSensitiveText(error.stack);
  return redacted;
}

function stringifyRedacted(value: unknown) {
  try {
    return redactSensitiveText(
      stringify(redactSensitiveValue(value)) ?? "Error"
    );
  } catch {
    return "Error";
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
