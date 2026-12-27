import { get } from "svelte/store";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import appearance from "@nucleum/shared-state/appearance/appearance.store";
import context from "@nucleum/client/runtime/context.store";
import { nucleumDatafnStatus } from "@nucleum/datafn/datafn.store";
import { resolvePageRoute } from "@nucleum/shared-state/commands/page-view-actions";
import type { IAction } from "@nucleum/shared-state/commands/action.type";
import view from "@21n/ui/environment/view.store";

/** One titled group of diagnostic fields. */
export type DiagnosticSection = {
  title: string;
  fields: Record<string, string | number | boolean | null | undefined>;
};

const MAX_VALUE_LENGTH = 300;
/**
 * The input limit before redaction. Longer text is cut at the last space
 * within this limit. If the prefix contains no space, only the ellipsis remains.
 */
export const MAX_SANITIZED_LENGTH = 1000;

const URL_PATTERN = /\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>()]+/gi;
const EMAIL_LOCAL_CHAR = /[\w.+-]/;
/** Sticky, so it matches the domain right after an "@" and nowhere else. */
const EMAIL_DOMAIN_PATTERN = /[\w-]+(?:\.[\w-]+)+/y;
const BEARER_PATTERN = /\b(Bearer|Basic)\s+[^\s"',;]+/gi;
const JWT_PATTERN = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const SECRET_KEY_SUFFIX =
  /token|secret|password|passwd|pwd|authorization|cookie|credentials?|session[_-]?id|signature|key/;
const SECRET_VALUE = /"[^"]*"?|'[^']*'?|[^\s"',;&}\]]+/;
/**
 * A secret-like key followed by its value, in query (`token=x`), label
 * (`token: x`) and JSON (`"access_token": "x"`) forms. Keys match in any
 * case and inside camelCase or snake_case names (`accessToken`, `api_key`).
 */
const SECRET_FIELD_PATTERN = new RegExp(
  String.raw`(["']?)\b([\w-]*?(?:${SECRET_KEY_SUFFIX.source}))\1(\s*[:=]\s*)(${SECRET_VALUE.source})`,
  "gi"
);
/** Namespaced account or guest ids and the DataFn database names built from them. */
const NAMESPACE_ID_PATTERN = /(?<![a-z\d])(user|guest)[:_][\w-]{6,}/gi;
const DATAFN_DB_NAME_PATTERN = /\bnucleum-datafn-[\w-]+/gi;
const MIN_IDENTIFIER_LENGTH = 4;

/** Escapes syntax characters for a standalone RegExp pattern without Unicode mode. */
function escapeRegExp(text: string) {
  return text.replace(/[\\^$.*+?()[{|]/g, "\\$&");
}

function redactSecretField(
  _match: string,
  quote: string,
  key: string,
  separator: string,
  value: string
) {
  const valueQuote = /^["']/.test(value) ? value[0] : "";
  return `${quote}${key}${quote}${separator}${valueQuote}[redacted]${valueQuote}`;
}

/**
 * Replaces email addresses in one linear pass: each "@" anchors the match,
 * and the local part is read backwards only up to the previous match.
 */
function redactEmails(text: string): string {
  let result = "";
  let copied = 0;
  let at = text.indexOf("@");
  while (at !== -1) {
    let start = at;
    while (start > copied && EMAIL_LOCAL_CHAR.test(text[start - 1])) start--;
    EMAIL_DOMAIN_PATTERN.lastIndex = at + 1;
    const domain = start < at ? EMAIL_DOMAIN_PATTERN.exec(text) : null;
    if (domain) {
      result += `${text.slice(copied, start)}[email]`;
      copied = at + 1 + domain[0].length;
    }
    at = text.indexOf("@", domain ? copied : at + 1);
  }
  return result + text.slice(copied);
}

/** Cuts text longer than {@link MAX_SANITIZED_LENGTH} at its last space. */
function boundSanitizedInput(text: string): string {
  if (text.length <= MAX_SANITIZED_LENGTH) return text;
  const cut = text.slice(0, MAX_SANITIZED_LENGTH);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 0))}...`;
}

/**
 * Defence in depth for report values: free-text sources are summarized
 * before they reach the report, and this still removes account identity and
 * secrets from any text that remains: URLs keep only their origin, and email addresses, bearer and
 * basic credentials, JWTs, secret-like key values, storage namespaces,
 * DataFn database names and the given identifiers are replaced. Text past
 * {@link MAX_SANITIZED_LENGTH} characters is dropped first.
 */
export function sanitizeDiagnosticText(
  text: string,
  identifiers: readonly string[] = []
): string {
  let result = boundSanitizedInput(text);
  const knownIdentifiers = [...new Set(identifiers)]
    .filter((identifier) => identifier.length >= MIN_IDENTIFIER_LENGTH)
    .sort((a, b) => b.length - a.length);
  for (const identifier of knownIdentifiers) {
    result = result.replace(
      new RegExp(escapeRegExp(identifier), "gi"),
      "[redacted]"
    );
  }
  return redactEmails(
    result
      .replace(URL_PATTERN, (url) => resolveOrigin(url) ?? "[url]")
      .replace(BEARER_PATTERN, "$1 [redacted]")
      .replace(JWT_PATTERN, "[redacted]")
      .replace(SECRET_FIELD_PATTERN, redactSecretField)
      .replace(DATAFN_DB_NAME_PATTERN, "[database]")
      .replace(NAMESPACE_ID_PATTERN, "$1:[redacted]")
  );
}

/**
 * Lists the current storage namespace and database names, in the forms they
 * take inside storage error messages, so the report can redact them.
 */
export function collectDiagnosticIdentifiers(): string[] {
  const { namespace, storageDbName } = get(nucleumDatafnStatus);
  const identifiers: string[] = [];
  if (storageDbName) identifiers.push(storageDbName);
  if (namespace) {
    identifiers.push(namespace, namespace.replaceAll(":", "_"));
    const id = namespace.slice(namespace.indexOf(":") + 1);
    if (id !== namespace) identifiers.push(id);
  }
  return identifiers;
}

function formatValue(
  value: string | number | boolean | null | undefined,
  identifiers: readonly string[]
) {
  if (value === undefined || value === null || value === "") return "-";
  const text = sanitizeDiagnosticText(
    String(value).replace(/\s+/g, " ").trim(),
    identifiers
  );
  return text.length > MAX_VALUE_LENGTH
    ? `${text.slice(0, MAX_VALUE_LENGTH)}...`
    : text;
}

/**
 * Formats diagnostic sections as plain text for pasting into a support
 * conversation. Every value is sanitized, with `identifiers` redacted as well.
 * Missing values print as "-" and long values are shortened.
 */
export function formatDiagnosticReport(
  sections: DiagnosticSection[],
  generatedAt: Date,
  identifiers: readonly string[] = []
): string {
  const lines = [`Diagnostic information (${generatedAt.toISOString()})`];
  for (const section of sections) {
    lines.push("", `## ${section.title}`);
    for (const [key, value] of Object.entries(section.fields)) {
      lines.push(`${key}: ${formatValue(value, identifiers)}`);
    }
  }
  return lines.join("\n");
}

/** The only values the report's `lastError` field can take. */
export const DIAGNOSTIC_ERROR_SUMMARIES = [
  "none",
  "network error",
  "auth error",
  "storage error",
  "conflict error",
  "validation error",
  "unknown error"
] as const;

export type DiagnosticErrorSummary =
  (typeof DIAGNOSTIC_ERROR_SUMMARIES)[number];

/** Checked in order; the first category whose pattern matches wins. */
const ERROR_CATEGORY_PATTERNS: [DiagnosticErrorSummary, RegExp][] = [
  [
    "storage error",
    /indexed\s*db|\bidb\b|dexie|quota|storage|database|transaction|opfs|sqlite/i
  ],
  [
    "auth error",
    /unauthori[sz]ed|forbidden|\b40[13]\b|\bauth|token|credential|session|log\s*in|permission|access denied/i
  ],
  ["conflict error", /conflict|\b409\b|version mismatch|stale|concurrent/i],
  [
    "validation error",
    /validat|invalid|schema|required|rejected|\b4(?:00|22)\b|must be/i
  ],
  [
    "network error",
    /network|fetch|timed?\s*out|timeout|offline|econn|enotfound|dns|socket|cors|connection|\b50[234]\b|unreachable/i
  ]
];

function readErrorMessage(error: unknown): string | undefined {
  if (typeof error === "string") return error;
  if (typeof error !== "object" || error === null || !("message" in error)) {
    return undefined;
  }
  const { message } = error;
  if (typeof message === "string") return message;
}

/**
 * Summarizes a sync error as one of {@link DIAGNOSTIC_ERROR_SUMMARIES}. The
 * message is free text that can carry record content, account ids and
 * credentials, so it is only classified and never echoed into the report.
 */
export function summarizeDiagnosticError(
  error: unknown
): DiagnosticErrorSummary {
  if (error === undefined || error === null || error === "") return "none";
  const message = readErrorMessage(error);
  if (message === undefined) return "unknown error";
  for (const [summary, pattern] of ERROR_CATEGORY_PATTERNS) {
    if (pattern.test(message)) return summary;
  }
  return "unknown error";
}

function trimSlashes(path: string): string {
  let start = 0;
  let end = path.length;
  while (start < end && path[start] === "/") start++;
  while (end > start && path[end - 1] === "/") end--;
  return path.slice(start, end);
}

/**
 * Reduces a URL path to the code-owned route of the page it opens, so record
 * ids, slugs and other user-chosen segments never reach the report. Extra
 * segments after the page route print as "/...".
 */
export function summarizeDiagnosticPath(
  pathname: string | undefined,
  actions: IAction[] | undefined
): string | undefined {
  if (pathname === undefined) return undefined;
  const path = trimSlashes(pathname);
  if (!path) return "/";
  const route = resolvePageRoute(actions ?? [], path);
  if (!route) return "[unrecognized route]";
  const routePath = route.action.path ?? route.action.action;
  return `/${routePath}${route.subPath?.length ? "/..." : ""}`;
}

/** Keeps only the origin of a URL so paths and query strings never leak. */
export function resolveOrigin(url: string | null | undefined) {
  if (!url) return undefined;
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the storage usage summary. It is asynchronous, so callers resolve
 * it ahead of a clipboard write to keep the click's user activation.
 */
export async function resolveStorageEstimate() {
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (!estimate) return undefined;
    const toMb = (bytes?: number) =>
      bytes === undefined ? "?" : (bytes / 1024 / 1024).toFixed(1);
    return `${toMb(estimate.usage)} MB of ${toMb(estimate.quota)} MB`;
  } catch {
    return undefined;
  }
}

/**
 * Collects app, device, sync and appearance details for troubleshooting.
 * It never includes account identity, user content, storage namespaces,
 * tokens or full URLs: free-text sources such as the sync error and the URL
 * path are reduced to finite summaries, and every value is still sanitized. It is synchronous so a click handler can write the
 * report to the clipboard without losing user activation (WebKit).
 */
export function collectDiagnosticSections(
  storage?: string
): DiagnosticSection[] {
  const app = get(appStore);
  const runtimeContext = get(context);
  const sync = get(nucleumDatafnStatus);
  const currentView = get(view);
  const currentAppearance = get(appearance);
  return [
    {
      title: "App",
      fields: {
        product: app.product,
        environment: app.env,
        version: app.version,
        build: app.build,
        path: summarizeDiagnosticPath(
          typeof location === "undefined" ? undefined : location.pathname,
          app.actions
        )
      }
    },
    {
      title: "Device",
      fields: {
        userAgent:
          typeof navigator === "undefined" ? undefined : navigator.userAgent,
        language:
          typeof navigator === "undefined" ? undefined : navigator.language,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        os: runtimeContext.os,
        embed: runtimeContext.embed,
        isEmbed: runtimeContext.isEmbed,
        isTouchDevice: runtimeContext.isTouchDevice,
        viewport:
          typeof window === "undefined"
            ? undefined
            : `${window.innerWidth}x${window.innerHeight} @${window.devicePixelRatio}x`,
        isPortrait: currentView.isPortrait,
        storage
      }
    },
    {
      title: "Sync",
      fields: {
        status: sync.status,
        mode: sync.nucleumMode ?? sync.mode,
        phase: sync.phase,
        online: sync.online,
        pendingChanges: sync.pendingChanges,
        lastSyncAt: sync.lastSyncAt
          ? new Date(sync.lastSyncAt).toISOString()
          : undefined,
        lastError: summarizeDiagnosticError(sync.lastError),
        server: resolveOrigin(sync.remoteUrl)
      }
    },
    {
      title: "Appearance",
      fields: {
        colorScheme: currentAppearance?.colorScheme?.id,
        isDark: currentAppearance?.colorScheme?.isDark,
        appStyle: currentAppearance?.appStyle
      }
    }
  ];
}

/**
 * Builds the plain-text report with the current storage namespace and
 * database names redacted. It is synchronous so a click handler can write it
 * to the clipboard within the click's user activation.
 */
export function buildDiagnosticReport(
  storage: string | undefined,
  generatedAt: Date
): string {
  return formatDiagnosticReport(
    collectDiagnosticSections(storage),
    generatedAt,
    collectDiagnosticIdentifiers()
  );
}
