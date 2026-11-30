import type { CaptureResult } from "posthog-js";
import { stringify } from "@21n/shared-utils/json.utils";

const SENSITIVE_NAMES = "access_token|refresh_token|id_token|token|code|state";
/** `?code=…`, `&state=…`, `#token=…`, also percent-encoded inside another URL. */
const SENSITIVE_URL_VALUE = new RegExp(
  `((?:[?&#;]|%3F|%26|%23)(?:${SENSITIVE_NAMES})(?:=|%3D))[^&#\\s"'<>\\\\]*`,
  "gi"
);
/** `"token":"…"` in serialized payloads, also with escaped quotes. */
const SENSITIVE_JSON_VALUE = new RegExp(
  `(\\\\?"(?:${SENSITIVE_NAMES})\\\\?"\\s*:\\s*\\\\?")[^"\\\\]*`,
  "gi"
);
const ABSOLUTE_URL_FRAGMENT = /(\bhttps?:\/\/[^\s"'<>#\\]*)#[^\s"'<>\\]*/gi;
const SENSITIVE_ROUTE = /^\/(?:share|oauth)(?:\/|$)/i;
const REDACTED = "[redacted]";
const MAX_DEPTH = 64;

/** Events that record interactions or the page itself; never sent from sensitive routes. */
const ROUTE_RESTRICTED_EVENTS = new Set([
  "$autocapture",
  "$rageclick",
  "$dead_click",
  "$copy_autocapture",
  "$$heatmap",
  "$snapshot"
]);
/** rrweb FullSnapshot and IncrementalSnapshot data, compressed and masked by replay. */
const RRWEB_DOM_EVENT_TYPES = new Set([2, 3]);

/** True for public-link and OAuth callback routes, whose URLs carry credentials. */
export function isSensitiveCapturePath(pathname: unknown) {
  return typeof pathname === "string" && SENSITIVE_ROUTE.test(pathname);
}

/** Removes URL fragments and credential values from free text. */
export function redactSensitiveText(text: string) {
  return text
    .replace(ABSOLUTE_URL_FRAGMENT, "$1")
    .replace(SENSITIVE_URL_VALUE, `$1${REDACTED}`)
    .replace(SENSITIVE_JSON_VALUE, `$1${REDACTED}`);
}

/** Converts an `errorLog` event detail into a redacted exception payload. */
export function resolveRedactedErrorPayload(detail: any): Error | string {
  const message = detail?.message;
  if (typeof message === "string") return redactSensitiveText(message);
  if (message) return redactSensitiveText(stringify(message) ?? "Error");
  const error = detail?.error;
  if (error instanceof Error) {
    const redacted = new Error(redactSensitiveText(error.message));
    redacted.name = error.name;
    redacted.stack = error.stack && redactSensitiveText(error.stack);
    return redacted;
  }
  if (typeof error === "string") return redactSensitiveText(error);
  if (error) return redactSensitiveText(stringify(error) ?? "Error");
  return "Error";
}

/**
 * PostHog `before_send` filter: drops interaction and replay events on
 * sensitive routes and redacts credentials from every remaining value.
 */
export function redactPosthogEvent(
  event: CaptureResult | null
): CaptureResult | null {
  if (!event) return null;
  if (ROUTE_RESTRICTED_EVENTS.has(event.event) && isOnSensitiveRoute(event))
    return null;
  try {
    const properties = event.properties ?? {};
    const snapshotData = properties.$snapshot_data;
    if (Array.isArray(snapshotData)) redactSnapshotData(snapshotData);
    redactInPlace(properties, 0, "$snapshot_data");
    if (event.$set) redactInPlace(event.$set, 0);
    if (event.$set_once) redactInPlace(event.$set_once, 0);
    return event;
  } catch {
    return null;
  }
}

function isOnSensitiveRoute(event: CaptureResult) {
  if (isSensitiveCapturePath(globalThis.location?.pathname)) return true;
  const properties = event.properties ?? {};
  if (isSensitiveCapturePath(properties.$pathname)) return true;
  if (isSensitiveUrl(properties.$current_url)) return true;
  const snapshotData = properties.$snapshot_data;
  return (
    Array.isArray(snapshotData) &&
    snapshotData.some(
      (item) =>
        isSensitiveUrl(item?.data?.href) ||
        isSensitiveUrl(item?.data?.payload?.href)
    )
  );
}

function isSensitiveUrl(value: unknown) {
  if (typeof value !== "string") return false;
  try {
    return isSensitiveCapturePath(new URL(value, "https://x.invalid").pathname);
  } catch {
    return false;
  }
}

function redactSnapshotData(items: unknown[]) {
  for (const item of items) {
    const type = (item as { type?: unknown } | null)?.type;
    if (typeof type === "number" && RRWEB_DOM_EVENT_TYPES.has(type)) continue;
    if (item && typeof item === "object") redactInPlace(item, 0);
  }
}

function redactInPlace(value: object, depth: number, skipKey?: string) {
  if (depth > MAX_DEPTH) throw new Error("PostHog payload too deep to redact");
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key === skipKey) continue;
    const entry = record[key];
    if (typeof entry === "string") record[key] = redactSensitiveText(entry);
    else if (entry && typeof entry === "object")
      redactInPlace(entry, depth + 1);
  }
}
