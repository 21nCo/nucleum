import posthog from "posthog-js";
import type { Readable } from "svelte/store";
import {
  SENSITIVE_URL_PARAMETERS,
  createPosthogCaptureFilter,
  redactSensitiveValue,
  resolveRedactedErrorPayload,
  type PosthogCaptureFilter
} from "@nucleum/client/runtime/telemetry/posthog-redaction";

/** Persisted SDK properties the SDK sends outside `before_send`, such as on `/flags`. */
const PERSISTED_URL_PROPERTIES = [
  "$initial_person_info",
  "$initial_referrer_info",
  "$initial_campaign_params",
  "$stored_person_properties"
];

/**
 * Runs PostHog only while `isAnalyticsEnabled` is true and the current route
 * is not a public-link or OAuth route, and returns its lifecycle cleanup.
 * PostHog is never initialised on those routes; when the app moves to one
 * later, capture stops until it leaves.
 */
export function installPosthogTelemetry(
  isAnalyticsEnabled: Readable<boolean>,
  pathname: Readable<string>
) {
  const projectKey: string | undefined = import.meta.env
    .VITE_POSTHOG_PROJECT_KEY;
  if (!projectKey) return () => {};
  const filter = createPosthogCaptureFilter();
  let isInitialized = false;
  let isEnabled = false;
  let isSensitive = false;

  function sync() {
    const shouldCapture = isEnabled && !isSensitive;
    if (!isInitialized) {
      if (!shouldCapture) return;
      initializePosthog(projectKey!, filter);
      isInitialized = true;
    }
    if (!shouldCapture) {
      if (!posthog.has_opted_out_capturing()) posthog.opt_out_capturing();
      return;
    }
    if (posthog.has_opted_out_capturing())
      posthog.opt_in_capturing({ captureEventName: false });
  }

  const handleError = (event: Event) => {
    if (!isInitialized || !isEnabled || filter.isOnSensitiveRoute()) return;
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
    isSensitive = filter.isOnSensitiveRoute();
    sync();
  });
  const unsubscribeConsent = isAnalyticsEnabled.subscribe((enabled) => {
    isEnabled = enabled;
    sync();
  });
  window.addEventListener("errorLog", handleError);
  return () => {
    unsubscribeConsent();
    unsubscribeRoute();
    window.removeEventListener("errorLog", handleError);
    if (isInitialized && !posthog.has_opted_out_capturing())
      posthog.opt_out_capturing();
  };
}

function initializePosthog(projectKey: string, filter: PosthogCaptureFilter) {
  posthog.init(projectKey, {
    api_host: "https://us.i.posthog.com",
    disable_capture_url_hashes: true,
    mask_personal_data_properties: true,
    custom_personal_data_properties: SENSITIVE_URL_PARAMETERS,
    enable_recording_console_log: false,
    logs: { captureConsoleLogs: false, beforeSend: filter.beforeSendLog },
    before_send: (event) => {
      sanitizePersistedProperties(posthog);
      return filter.beforeSend(event);
    },
    loaded: () => sanitizePersistedProperties(posthog),
    session_recording: {
      maskTextSelector: ".email, .sensitive, .userdata"
    }
  });
}

/**
 * Redacts credential URLs that an earlier page, app version or the first
 * capture stored in SDK persistence, before the SDK sends them on `/flags`.
 */
export function sanitizePersistedProperties(instance: {
  persistence?: {
    props?: Record<string, unknown>;
    register(props: Record<string, unknown>): unknown;
  };
}) {
  const persistence = instance.persistence;
  if (!persistence?.props) return;
  const updates: Record<string, unknown> = {};
  for (const key of PERSISTED_URL_PROPERTIES) {
    const value = persistence.props[key];
    if (value === undefined || value === null) continue;
    const redacted = redactSensitiveValue(value);
    if (JSON.stringify(redacted) !== JSON.stringify(value))
      updates[key] = redacted;
  }
  if (Object.keys(updates).length) persistence.register(updates);
}
