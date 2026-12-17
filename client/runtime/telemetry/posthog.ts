import posthog, { type CaptureResult } from "posthog-js";
import type { Readable } from "svelte/store";
import {
  SENSITIVE_URL_PARAMETERS,
  createPosthogCaptureFilter,
  redactSensitiveValue,
  resolveRedactedErrorPayload
} from "@nucleum/client/runtime/telemetry/posthog-redaction";

/** Persisted SDK properties the SDK sends outside `before_send`, such as on `/flags`. */
const PERSISTED_URL_PROPERTIES = [
  "$initial_person_info",
  "$initial_referrer_info",
  "$initial_campaign_params",
  "$stored_person_properties"
];

/**
 * One filter and one capture state for the page. posthog-js is a singleton
 * that keeps the callbacks of its first `init`, so a remounted installation
 * must update the same state those callbacks read.
 */
const filter = createPosthogCaptureFilter();
const PRIVATE_REPLAY_TEXT = ".email, .sensitive, .userdata";
const captureGenerations = new WeakMap<object, number>();
const capture = {
  activeInstall: 0,
  lastInstall: 0,
  consentGeneration: 0,
  lastConsentEnd: -Infinity,
  isEnabled: false,
  isInitialized: false,
  isRecordingAllowed: true
};

/** The signed-in account to identify, and the id the SDK was last given. */
export interface PosthogUserIdentity {
  id: string;
  properties?: Record<string, unknown>;
}
const identity = {
  pending: null as PosthogUserIdentity | null,
  appliedId: null as string | null
};

/**
 * Records the account analytics should identify. PostHog ignores `identify`
 * before `init`, which waits for consent and a non-sensitive route, so the
 * identity is applied once capture is allowed, and again when it changes.
 * The returned release ends the account context: a later account's consent
 * then never identifies this one, and when this account was identified the
 * SDK identity is reset so later events stay anonymous until the next
 * consenting account is identified.
 */
export function setPosthogUserIdentity(next: PosthogUserIdentity) {
  identity.pending = next;
  applyUserIdentity();
  return () => {
    if (identity.pending === next) identity.pending = null;
    if (identity.appliedId !== next.id) return;
    identity.appliedId = null;
    posthog.reset();
  };
}

function applyUserIdentity() {
  const next = identity.pending;
  if (!next || next.id === identity.appliedId) return;
  if (!capture.isInitialized || !isCaptureAllowed()) return;
  if (posthog.has_opted_out_capturing()) return;
  posthog.identify(next.id, next.properties);
  identity.appliedId = next.id;
}

/**
 * True only while an installation is mounted, its analytics consent is on and
 * the app is off public-link and OAuth routes. The SDK's own opt-in state is
 * shared with other tabs through storage, so it cannot decide this alone.
 */
function isCaptureAllowed() {
  return (
    capture.activeInstall !== 0 &&
    capture.isEnabled &&
    !filter.isOnSensitiveRoute()
  );
}

/**
 * Runs PostHog only while `isAnalyticsEnabled` is true and the current route
 * is not a public-link or OAuth route, and returns its lifecycle cleanup.
 * PostHog is never initialised on those routes; when the app moves to one
 * later, nothing is sent and session replay stops until it leaves.
 */
export function installPosthogTelemetry(
  isAnalyticsEnabled: Readable<boolean>,
  pathname: Readable<string>
) {
  const projectKey: string | undefined = import.meta.env
    .VITE_POSTHOG_PROJECT_KEY;
  if (!projectKey) return () => {};
  const installId = ++capture.lastInstall;
  capture.activeInstall = installId;
  capture.isEnabled = false;
  discardPendingCaptures();
  const isActive = () => capture.activeInstall === installId;

  function sync() {
    if (!isActive()) return;
    if (!capture.isInitialized) {
      if (!isCaptureAllowed()) return;
      initializePosthog(projectKey!);
      capture.isInitialized = true;
    }
    if (!capture.isEnabled) {
      if (!posthog.has_opted_out_capturing()) posthog.opt_out_capturing();
    } else if (posthog.has_opted_out_capturing()) {
      posthog.opt_in_capturing({ captureEventName: false });
    }
    syncSessionRecording();
    applyUserIdentity();
  }

  const handleError = (event: Event) => {
    if (!capture.isInitialized || !isActive() || !isCaptureAllowed()) return;
    try {
      posthog.captureException(
        resolveRedactedErrorPayload((event as CustomEvent).detail)
      );
    } catch (e) {
      console.error("Error capturing error", e);
    }
  };
  const unsubscribeRoute = pathname.subscribe((path) => {
    filter.noteRoute(path);
    sync();
  });
  const unsubscribeConsent = isAnalyticsEnabled.subscribe((enabled) => {
    if (!isActive()) return;
    const revoked = capture.isEnabled && !enabled;
    capture.isEnabled = enabled;
    if (revoked) discardPendingCaptures();
    sync();
  });
  window.addEventListener("errorLog", handleError);
  return () => {
    unsubscribeConsent();
    unsubscribeRoute();
    window.removeEventListener("errorLog", handleError);
    if (!isActive()) return;
    capture.activeInstall = 0;
    capture.isEnabled = false;
    discardPendingCaptures();
    syncSessionRecording();
  };
}

/** Stops session replay while capture is not allowed and resumes it after. */
function syncSessionRecording() {
  if (!capture.isInitialized) return;
  const isAllowed = isCaptureAllowed();
  if (isAllowed === capture.isRecordingAllowed) return;
  capture.isRecordingAllowed = isAllowed;
  if (isAllowed) posthog.startSessionRecording();
  else posthog.stopSessionRecording();
}

/** Fence the SDK's queued requests and any replay still being compressed. */
function discardPendingCaptures() {
  if (!capture.isInitialized) return;
  capture.consentGeneration++;
  capture.lastConsentEnd = Date.now();
}

/** The SDK shares this transport entry point across batches, retries and unload beacons. */
function guardTransport() {
  const send = posthog._send_request.bind(posthog);
  posthog._send_request = (request) => {
    if (!isCaptureAllowed()) return;
    const generation = capture.consentGeneration;
    let data = request.data;
    const isCurrent = (event: object) =>
      captureGenerations.get(event) === generation;
    if (Array.isArray(data) && data.some((item) => captureGenerations.has(item))) {
      const current = data.filter(isCurrent);
      if (!current.length) return;
      data = current;
    } else if (
      data &&
      typeof data === "object" &&
      captureGenerations.has(data) &&
      !isCurrent(data)
    ) {
      return;
    }
    send({
      ...request,
      data,
      callback: (response) => {
        if (generation === capture.consentGeneration)
          request.callback?.(response);
      }
    });
  };
}

/** Keep SDK consent in the page since the app owns the persisted preference. */
function useLocalSdkConsent() {
  const consent = posthog.consent;
  let choice: typeof consent.consent = -1;
  Object.defineProperty(consent, "consent", { get: () => choice });
  consent.optInOut = (enabled) => {
    choice = enabled ? 1 : 0;
  };
  consent.reset = () => {
    choice = -1;
  };
}

/** Exclude rrweb records still in asynchronous compression at revocation. */
function discardStaleReplayItems(event: CaptureResult): CaptureResult | null {
  const snapshots: unknown = event.properties?.$snapshot_data;
  if (!Array.isArray(snapshots)) return event;
  const current = snapshots.filter(
    (item) =>
      typeof item?.timestamp === "number" &&
      item.timestamp > capture.lastConsentEnd
  );
  if (!current.length) return null;
  return {
    ...event,
    properties: { ...event.properties, $snapshot_data: current }
  };
}

/** Discards Logs because the SDK appends the page URL after its callback. */
function initializePosthog(projectKey: string) {
  posthog.init(projectKey, {
    api_host: "https://us.i.posthog.com",
    disable_capture_url_hashes: true,
    mask_personal_data_properties: true,
    custom_personal_data_properties: SENSITIVE_URL_PARAMETERS,
    enable_recording_console_log: false,
    logs: { captureConsoleLogs: false, beforeSend: () => null },
    before_send: (event) => {
      if (!isCaptureAllowed()) return null;
      sanitizePersistedProperties(posthog);
      const allowed =
        event?.event === "$snapshot" && capture.consentGeneration
          ? discardStaleReplayItems(event)
          : event;
      const sanitized = filter.beforeSend(allowed);
      if (sanitized)
        captureGenerations.set(sanitized, capture.consentGeneration);
      return sanitized;
    },
    loaded: () => {
      useLocalSdkConsent();
      guardTransport();
      const pendingId = identity.pending?.id;
      if (!pendingId || posthog.get_distinct_id() !== pendingId)
        posthog.reset(true);
      sanitizePersistedProperties(posthog);
    },
    session_recording: {
      maskTextSelector: "*",
      maskTextFn: (text, element) => {
        if (!element || element.closest(PRIVATE_REPLAY_TEXT))
          return text.replace(/\S/g, "*");
        return redactReplayField("text", text);
      },
      maskAttributeFn: (name, value) =>
        redactReplayField(name.replace(/^data-/i, ""), value)
    }
  });
}

/** Redact rrweb fields before the recorder compresses full and incremental DOM. */
function redactReplayField(name: string, value: string): string {
  const sanitized = redactSensitiveValue({ [name]: value }) as Record<
    string,
    unknown
  >;
  return typeof sanitized[name] === "string" ? sanitized[name] : "[redacted]";
}

/**
 * Redacts credential URLs that an earlier page, app version or the first
 * capture stored in SDK persistence, before the SDK sends them on `/flags`.
 * Each property is handled on its own and removed when it cannot be
 * sanitised, so one malformed value cannot leave another one unredacted.
 */
export function sanitizePersistedProperties(instance: {
  persistence?: {
    props?: Record<string, unknown>;
    register(props: Record<string, unknown>): unknown;
    unregister(prop: string): unknown;
  };
}) {
  const persistence = instance.persistence;
  if (!persistence?.props) return;
  for (const key of PERSISTED_URL_PROPERTIES) {
    const value = persistence.props[key];
    if (value === undefined || value === null) continue;
    try {
      const redacted = redactSensitiveValue(value);
      if (JSON.stringify(redacted) !== JSON.stringify(value))
        persistence.register({ [key]: redacted });
    } catch {
      dropPersistedProperty(persistence, key);
    }
  }
}

function dropPersistedProperty(
  persistence: {
    props?: Record<string, unknown>;
    unregister(prop: string): unknown;
  },
  key: string
) {
  try {
    persistence.unregister(key);
  } catch {
    if (persistence.props) delete persistence.props[key];
  }
}
