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
/** PostHog payloads keep every entry and character; too-deep values are dropped. */
const REDACTION_OPTIONS = {
  maxDepth: MAX_DEPTH,
  maxArrayEntries: Number.MAX_SAFE_INTEGER,
  maxObjectEntries: Number.MAX_SAFE_INTEGER,
  maxStringLength: Number.MAX_SAFE_INTEGER,
  redactionMarker: REDACTED
};
const MAX_URL_DEPTH = 8;
const ABSOLUTE_URL = /^[a-z][a-z\d+.-]*:\//i;
const URL_USERINFO = /^((?:[a-z][a-z\d+.-]*:)?\/\/)[^/?#\\]*@/i;
const PERCENT_ENCODED = /%[\da-f]{2}/i;
const QUERY_DELIMITER = /[=&#]/;
const RELATIVE_URL_START = /^(?:\/|\.\.?\/|(?:share|oauth)(?:[/?#]|$))/i;
const PATH_WITH_QUERY = /^[\w.~-]+(?:\/[\w.~-]*)*\?/;
/** Absolute URLs, and root-relative ones with a literal or encoded `?` or `#`. */
const URL_IN_TEXT =
  /\bhttps?:\/\/[^\s"'<>\\]+|(?<![\w/])\/[^\s"'<>\\?#]*?(?:[?#]|%(?:25)*(?:3f|23))[^\s"'<>\\]*/gi;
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
 * SDK identifiers whose names look like credentials to the shared redactor
 * (`$session_id`), so they are redacted by value only.
 */
const SDK_IDENTIFIER_PROPERTIES = new Set([
  "$session_id",
  "$window_id",
  "distinct_id",
  "$device_id",
  "$anon_distinct_id"
]);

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
        !SDK_IDENTIFIER_PROPERTIES.has(key) &&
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
    for (const key of SDK_IDENTIFIER_PROPERTIES) {
      if (Object.hasOwn(properties, key))
        result[key] = redactSensitiveValue(properties[key]);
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

/** True for a field or parameter name either redactor treats as a credential. */
function isCredentialName(key: string) {
  if (isExtraCredentialField(key)) return true;
  const shared = redactOAuthValue({ [key]: true }, REDACTION_OPTIONS);
  return (shared as Record<string, unknown>)[key] === REDACTED;
}

/**
 * Removes the fragment, userinfo and credential parameters from an absolute,
 * protocol-relative, root-relative or path-relative URL, including every
 * redirect nested in its parameter values and every URL encoded in the part
 * before its first literal `?`. Only those bytes change, so the result keeps
 * its encoding and a second pass returns it unchanged.
 */
function redactCaptureUrl(candidate: string, depth = 0): string {
  if (depth > MAX_URL_DEPTH) return REDACTED;
  const url = cutFragment(candidate).replace(URL_USERINFO, "$1");
  const queryStart = url.indexOf("?");
  const end = queryStart < 0 ? url.length : queryStart;
  const reference = redactEncodedReference(url.slice(0, end), depth);
  if (queryStart < 0) return reference;
  const route = isCredentialRoute(url.slice(0, end));
  const query = redactQuery(url.slice(queryStart + 1), depth, route);
  return `${reference}?${query.text}`;
}

/**
 * True when a URL reference, at any decoding level, resolves to a public-link
 * or OAuth route, whose credential travels in the fragment. A level that
 * cannot be decoded or parsed counts as one, failing closed.
 */
function isCredentialRoute(reference: string) {
  if (isSensitiveUrl(reference)) return true;
  let level = reference;
  for (let depth = 0; depth < MAX_URL_DEPTH; depth++) {
    if (!PERCENT_ENCODED.test(level)) return false;
    const decoded = decodeLevel(level);
    if (!decoded) return true;
    level = decoded.points.join("");
    const pathname = urlPathname(level);
    if (pathname === null || SENSITIVE_ROUTE.test(pathname)) return true;
  }
  return true;
}

/**
 * Decodes the part of a URL before its first literal `?` one level at a time
 * and redacts each level as a URL, so a `?`, `#` or userinfo hidden by
 * percent-encoding is treated like a literal one. An encoded `#` or `?` in a
 * path segment is therefore cut or parsed too, which fails closed.
 */
function redactEncodedReference(reference: string, depth: number): string {
  if (!PERCENT_ENCODED.test(reference)) return reference;
  const level = decodeLevel(reference);
  if (!level) return REDACTED;
  const decoded = level.points.join("");
  return writeBackLevel(reference, level, redactCaptureUrl(decoded, depth + 1));
}

/** A redacted query component; `fragment` is set when an encoded `#` cut it. */
interface RedactedQuery {
  text: string;
  fragment: boolean;
}

/** A redacted parameter key; `credential` is set when its value is a credential. */
interface RedactedKey extends RedactedQuery {
  credential: boolean;
}

/**
 * Redacts a query split on its literal `&` and `=`. A key, or a pair without
 * a literal `=`, may hide further pairs behind percent-encoding, so it is
 * decoded level by level and parsed again; a `#` found there ends the query.
 * On a credential route a `#` at any decoding level of a value ends it too.
 */
function redactQuery(
  query: string,
  depth: number,
  credentialRoute: boolean
): RedactedQuery {
  const kept: string[] = [];
  for (const pair of query.split("&")) {
    const separator = pair.indexOf("=");
    const key = redactQueryKey(
      separator < 0 ? pair : pair.slice(0, separator),
      depth,
      credentialRoute
    );
    if (key.fragment)
      return { text: [...kept, key.text].join("&"), fragment: true };
    if (separator < 0) {
      kept.push(key.text);
      continue;
    }
    const rawValue = pair.slice(separator + 1);
    if (key.credential) {
      kept.push(
        `${key.text}=${isRedactionMarker(rawValue) ? rawValue : REDACTED}`
      );
      continue;
    }
    const value = credentialRoute
      ? cutEncodedFragment(rawValue, depth + 1)
      : { text: rawValue, fragment: false };
    kept.push(`${key.text}=${redactParameterValue(value.text, depth + 1)}`);
    if (value.fragment) return { text: kept.join("&"), fragment: true };
  }
  return { text: kept.join("&"), fragment: false };
}

/**
 * Cuts a raw value at the first `#` found at any decoding level, writing the
 * cut back at its original depth; a malformed or too deep level is the marker.
 */
function cutEncodedFragment(raw: string, depth: number): RedactedQuery {
  if (depth > MAX_URL_DEPTH) return { text: REDACTED, fragment: false };
  const fragmentStart = raw.indexOf("#");
  if (fragmentStart >= 0)
    return { text: raw.slice(0, fragmentStart), fragment: true };
  if (!PERCENT_ENCODED.test(raw)) return { text: raw, fragment: false };
  const level = decodeLevel(raw);
  if (!level) return { text: REDACTED, fragment: false };
  const inner = cutEncodedFragment(level.points.join(""), depth + 1);
  if (!inner.fragment) return { text: raw, fragment: false };
  return { text: writeBackLevel(raw, level, inner.text), fragment: true };
}

/**
 * Redacts a raw parameter key. It is a credential when any encoding level
 * names one or when the pair its literal value continues is a credential.
 */
function redactQueryKey(
  rawKey: string,
  depth: number,
  credentialRoute: boolean
): RedactedKey {
  const nested = redactKeyLevels(rawKey, depth, credentialRoute);
  return {
    ...nested,
    credential: isCredentialKey(rawKey) || nested.credential
  };
}

/**
 * Decodes a raw key level by level. A level that shows an `=`, `&` or `#` is
 * parsed as a query and written back at its original depth; a malformed or
 * too deep level becomes the marker.
 */
function redactKeyLevels(
  raw: string,
  depth: number,
  credentialRoute: boolean
): RedactedKey {
  const marker = { text: REDACTED, fragment: false, credential: true };
  if (depth > MAX_URL_DEPTH) return marker;
  if (!PERCENT_ENCODED.test(raw))
    return { text: raw, fragment: false, credential: false };
  const level = decodeLevel(raw);
  if (!level) return marker;
  const decoded = level.points.join("");
  const inner = QUERY_DELIMITER.test(decoded)
    ? redactEncodedQuery(decoded, depth + 1, credentialRoute)
    : redactKeyLevels(decoded, depth + 1, credentialRoute);
  return { ...inner, text: writeBackLevel(raw, level, inner.text) };
}

/** Redacts a decoded key level that holds query delimiters. */
function redactEncodedQuery(
  decoded: string,
  depth: number,
  credentialRoute: boolean
): RedactedKey {
  const fragmentStart = decoded.indexOf("#");
  const query = fragmentStart < 0 ? decoded : decoded.slice(0, fragmentStart);
  const redacted = redactQuery(query, depth, credentialRoute);
  const tail = query.slice(query.lastIndexOf("&") + 1);
  const tailSeparator = tail.indexOf("=");
  const tailKey = tailSeparator < 0 ? tail : tail.slice(0, tailSeparator);
  return {
    text: redacted.text,
    fragment: fragmentStart >= 0 || redacted.fragment,
    credential: redactQueryKey(tailKey, depth, credentialRoute).credential
  };
}

/**
 * True when any encoding level of a raw parameter key is a credential name,
 * so `%2563ode` counts as `code`; a malformed or too deep key fails closed.
 */
function isCredentialKey(rawKey: string) {
  let key = rawKey.replaceAll("+", " ");
  for (let depth = 0; depth <= MAX_URL_DEPTH; depth++) {
    const level = decodeLevel(key);
    if (!level) return true;
    key = level.points.join("");
    if (isCredentialName(key)) return true;
    if (!PERCENT_ENCODED.test(key)) return false;
  }
  return true;
}

/**
 * Sanitizes one raw parameter value at every encoding level. A level that is
 * a URL reference is redacted as a URL, whose own parameters and encoded
 * reference carry any deeper levels. Any other level is text: credential
 * assignments in it are redacted, a `#` is kept, and a remaining
 * percent-encoded level is decoded and classified again.
 */
function redactParameterValue(raw: string, depth: number): string {
  if (depth > MAX_URL_DEPTH) return REDACTED;
  if (classifyDecodedValue(raw) === "url") return redactCaptureUrl(raw, depth);
  const sanitized = prepareCaptureText(raw, depth);
  if (!PERCENT_ENCODED.test(sanitized)) return sanitized;
  const level = decodeLevel(sanitized);
  if (!level) return REDACTED;
  const decoded = level.points.join("");
  return writeBackLevel(
    sanitized,
    level,
    redactParameterValue(decoded, depth + 1)
  );
}

/**
 * Writes a redacted decoded level back into its raw text by re-encoding only
 * the span that differs, so untouched bytes keep their original encoding.
 */
function writeBackLevel(
  raw: string,
  level: { points: string[]; offsets: number[] },
  redacted: string
) {
  if (redacted === level.points.join("")) return raw;
  const inner = Array.from(redacted);
  const prefix = commonPrefixLength(level.points, inner);
  const suffix = commonSuffixLength(level.points, inner, prefix);
  return (
    raw.slice(0, level.offsets[prefix]) +
    encodeURIComponent(inner.slice(prefix, inner.length - suffix).join("")) +
    raw.slice(level.offsets[level.points.length - suffix])
  );
}

/**
 * Decides whether one decoded level is a URL reference: absolute,
 * protocol-relative, root-relative, dot-relative, a bare sensitive route or a
 * path-relative reference with a query. Anything else is text.
 */
function classifyDecodedValue(value: string): "url" | "text" {
  return ABSOLUTE_URL.test(value) ||
    RELATIVE_URL_START.test(value) ||
    PATH_WITH_QUERY.test(value)
    ? "url"
    : "text";
}

/**
 * Decodes one percent-encoding level into code points, recording where each
 * starts in the raw text; returns null when the encoding is malformed.
 */
function decodeLevel(raw: string) {
  const points: string[] = [];
  const offsets: number[] = [];
  let index = 0;
  try {
    while (index < raw.length) {
      offsets.push(index);
      if (raw[index] !== "%") {
        const point = String.fromCodePoint(raw.codePointAt(index)!);
        points.push(point);
        index += point.length;
        continue;
      }
      const lead = Number.parseInt(raw.slice(index + 1, index + 3), 16);
      const bytes = lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
      const sequence = raw.slice(index, index + bytes * 3);
      points.push(decodeURIComponent(sequence));
      index += sequence.length;
    }
  } catch {
    return null;
  }
  offsets.push(raw.length);
  return { points, offsets };
}

function commonPrefixLength(left: string[], right: string[]) {
  let length = 0;
  while (
    length < left.length &&
    length < right.length &&
    left[length] === right[length]
  )
    length++;
  return length;
}

function commonSuffixLength(left: string[], right: string[], prefix: number) {
  let length = 0;
  while (
    length < left.length - prefix &&
    length < right.length - prefix &&
    left[left.length - 1 - length] === right[right.length - 1 - length]
  )
    length++;
  return length;
}

/** True when a value already holds the marker at some encoding level. */
function isRedactionMarker(raw: string) {
  let value = raw;
  for (let depth = 0; depth <= MAX_URL_DEPTH; depth++) {
    if (value === REDACTED) return true;
    const level = PERCENT_ENCODED.test(value) && decodeLevel(value);
    if (!level) return false;
    value = level.points.join("");
  }
  return false;
}

function cutFragment(value: string) {
  const fragmentStart = value.indexOf("#");
  return fragmentStart < 0 ? value : value.slice(0, fragmentStart);
}

/** Covers credential assignments nested in text, including escaped quotes. */
function prepareCaptureText(text: string, depth = 0) {
  const prepared = text
    .replace(URL_IN_TEXT, (candidate) => {
      try {
        return redactCaptureUrl(candidate, depth);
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
    if (!isCredentialName(field[1])) continue;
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
  const pathname = urlPathname(value);
  return pathname !== null && isSensitiveCapturePath(pathname);
}

/** The pathname a URL reference resolves to, or null when it cannot be parsed. */
function urlPathname(value: string) {
  try {
    return new URL(value, "https://x.invalid").pathname;
  } catch {
    return null;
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
