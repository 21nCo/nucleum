import posthog from "posthog-js";
import type { AssignableWindow } from "posthog-js/lib/src/utils/globals";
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
/** Private surfaces, plus code blocks whose highlighting splits keys from values. */
const PRIVATE_REPLAY_TEXT =
  ".email, .sensitive, .userdata, .ph-mask, pre, code, .hljs";
const captureGenerations = new WeakMap<object, number>();
const capture = {
  activeInstall: 0,
  lastInstall: 0,
  consentGeneration: 0,
  collectorGeneration: 0,
  isEnabled: false,
  isInitialized: false,
  isRecordingAllowed: true,
  configureCollectors: undefined as ((enabled: boolean) => void) | undefined,
  syncControls: undefined as ((enabled: boolean) => void) | undefined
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
 * Runs PostHog while the caller authorizes analytics on an ordinary route,
 * and returns its lifecycle cleanup.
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
    } else if (isCaptureAllowed() && posthog.has_opted_out_capturing()) {
      posthog.opt_in_capturing({ captureEventName: false });
    }
    syncSessionRecording();
    applyUserIdentity();
    capture.syncControls?.(isCaptureAllowed());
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

/**
 * Stop replay while delivery is closed. The recorder drains synchronously
 * because per-record compression is disabled, while transport gzip stays on.
 */
function syncSessionRecording() {
  if (!capture.isInitialized) return;
  const isAllowed = isCaptureAllowed();
  if (isAllowed === capture.isRecordingAllowed) return;
  capture.isRecordingAllowed = isAllowed;
  if (!isAllowed) {
    capture.collectorGeneration++;
    posthog.stopSessionRecording();
  }
  capture.configureCollectors?.(isAllowed);
  if (isAllowed) posthog.startSessionRecording();
}

/** Fence the SDK's queued requests, including those produced by the recorder. */
function discardPendingCaptures() {
  if (!capture.isInitialized) return;
  capture.consentGeneration++;
  capture.syncControls?.(false);
}

/** The SDK shares this transport entry point across batches, retries and unload beacons. */
function guardTransport(sdk: typeof posthog) {
  const send = sdk._send_request.bind(sdk);
  const controls = new Set<() => void>();
  let interrupted = false;
  if (sdk === posthog) capture.syncControls = (enabled) => {
    if (!enabled) {
      for (const cancel of controls) cancel();
      controls.clear();
    } else if (interrupted) {
      interrupted = false;
      sdk._remoteConfigLoader?.load();
      sdk.reloadFeatureFlags();
    }
  };
  sdk._send_request = (request) => {
    const flags = request.url.includes("/flags/");
    const control = flags || /\/array\/[^/?]+\/config(?:\?|$)/.test(request.url);
    const cancel = () => {
      interrupted = true;
      if (flags) request.callback?.({ statusCode: 499 });
    };
    if (!isCaptureAllowed()) {
      if (control) cancel();
      return;
    }
    const generation = capture.consentGeneration;
    let data = request.data;
    const isCurrent = (event: object) =>
      captureGenerations.get(event) === generation;
    if (Array.isArray(data) && data.some((item) => captureGenerations.has(item))) {
      const current = data.filter(isCurrent);
      if (!current.length) return;
      data = current;
    } else if (data && typeof data === "object") {
      if (!captureGenerations.has(data)) captureGenerations.set(data, generation);
      if (!isCurrent(data)) return;
    }
    if (control) controls.add(cancel);
    send({
      ...request,
      data,
      callback: (response) => {
        if (control && !controls.delete(cancel)) return;
        if (generation === capture.consentGeneration)
          request.callback?.(response);
      }
    });
  };
}

/** Keep SDK consent in the page since the app owns the persisted preference. */
function useLocalSdkConsent(sdk: typeof posthog) {
  const consent = sdk.consent;
  let choice: typeof consent.consent = -1;
  Object.defineProperty(consent, "consent", {
    get: () => (isCaptureAllowed() ? choice : 0)
  });
  consent.optInOut = (enabled) => {
    choice = enabled ? 1 : 0;
  };
  consent.reset = () => {
    choice = -1;
  };
}

/** Use the SDK's config lifecycle to remove listeners and clear the heatmap buffer. */
function configureAutomaticCapture(sdk: typeof posthog) {
  const { autocapture, capture_heatmaps, capture_dead_clicks } = sdk.config;
  return (enabled: boolean) => {
    Object.assign(sdk.config, {
      capture_heatmaps: enabled ? capture_heatmaps : false,
      capture_dead_clicks: enabled ? capture_dead_clicks : false
    });
    sdk.set_config({ autocapture: enabled ? autocapture : false });
  };
}

/** Tie both dead-click collectors to the permission window that started them. */
function guardDeadClickCollectors() {
  const extensions = (window as AssignableWindow).__PosthogExtensions__;
  if (!extensions) return;
  const load = extensions.loadExternalDependency;
  if (load) {
    extensions.loadExternalDependency = (instance, kind, callback) => {
      if (!Object.is(instance, posthog) || kind !== "dead-clicks-autocapture")
        return load.call(extensions, instance, kind, callback);
      if (!isCaptureAllowed()) return;
      const generation = capture.collectorGeneration;
      load.call(extensions, instance, kind, (...args) => {
        if (generation === capture.collectorGeneration && isCaptureAllowed())
          callback(...args);
      });
    };
  }

  let create = extensions.initDeadClicksAutocapture;
  const createGuarded: NonNullable<typeof create> = (instance, config) => {
    if (!Object.is(instance, posthog)) return create!(instance, config);
    const generation = capture.collectorGeneration;
    let active = false;
    const isCurrent = () =>
      active && generation === capture.collectorGeneration && isCaptureAllowed();
    const guardedInstance: typeof instance = Object.create(instance, {
      capture: {
        value: (...args: Parameters<typeof instance.capture>) =>
          isCurrent() ? instance.capture(...args) : undefined
      }
    });
    const onCapture = config.__onCapture;
    const collector = create!(guardedInstance, {
      ...config,
      __onCapture: onCapture &&
        ((...args) => {
          if (isCurrent()) onCapture(...args);
        })
    });
    return {
      start(target) {
        active = generation === capture.collectorGeneration && isCaptureAllowed();
        if (active) collector.start(target);
      },
      stop() {
        active = false;
        collector.stop();
      }
    };
  };
  Object.defineProperty(extensions, "initDeadClicksAutocapture", {
    configurable: true,
    enumerable: true,
    get: () => create && createGuarded,
    set: (factory: typeof create) => {
      create = factory;
    }
  });
}

/** Discards Logs because the SDK appends the page URL after its callback. */
function initializePosthog(projectKey: string) {
  guardDeadClickCollectors();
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
      const sanitized = filter.beforeSend(event);
      if (sanitized)
        captureGenerations.set(sanitized, capture.consentGeneration);
      return sanitized;
    },
    loaded: (instance = posthog) => {
      const sdk = instance as typeof posthog;
      useLocalSdkConsent(sdk);
      guardTransport(sdk);
      if (sdk === posthog)
        capture.configureCollectors = configureAutomaticCapture(sdk);
      if (
        sdk.get_property("$user_state") !== "anonymous" &&
        sdk.get_distinct_id() !== identity.pending?.id
      ) {
        sdk.reset(true);
      }
      sanitizePersistedProperties(sdk);
    },
    session_recording: {
      compress_events: false,
      recordBody: false,
      maskTextSelector: "*",
      maskTextFn: redactReplayText,
      maskAttributeFn: (name, value, element) =>
        !element || element.closest(PRIVATE_REPLAY_TEXT)
          ? "[redacted]"
          : redactReplayField(name.replace(/^data-/i, ""), value)
    }
  });
}

/** Mask private surfaces and redact self-identifying credentials in each text node. */
function redactReplayText(text: string, element?: HTMLElement | null): string {
  if (!element || element.closest(PRIVATE_REPLAY_TEXT))
    return text.replace(/\S/g, "*");
  return redactReplayField("text", text);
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
