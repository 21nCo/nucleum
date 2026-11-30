import posthog from "posthog-js";
import type { Readable } from "svelte/store";
import {
  isSensitiveCapturePath,
  redactPosthogEvent,
  resolveRedactedErrorPayload
} from "@nucleum/client/runtime/telemetry/posthog-redaction";

/**
 * Runs PostHog only while `isAnalyticsEnabled` is true and returns its
 * lifecycle cleanup. Every capture passes through the credential filter.
 */
export function installPosthogTelemetry(isAnalyticsEnabled: Readable<boolean>) {
  const projectKey: string | undefined = import.meta.env
    .VITE_POSTHOG_PROJECT_KEY;
  if (!projectKey) return () => {};
  let isInitialized = false;
  let isEnabled = false;
  const handleError = (event: Event) => {
    if (!isInitialized || !isEnabled) return;
    try {
      posthog.captureException(
        resolveRedactedErrorPayload((event as CustomEvent).detail)
      );
    } catch (e) {
      console.error("Error capturing error", e);
    }
  };
  const unsubscribe = isAnalyticsEnabled.subscribe((enabled) => {
    isEnabled = enabled;
    if (!enabled) {
      if (isInitialized) posthog.opt_out_capturing();
      return;
    }
    if (!isInitialized) {
      initializePosthog(projectKey);
      isInitialized = true;
    }
    if (posthog.has_opted_out_capturing())
      posthog.opt_in_capturing({ captureEventName: false });
  });
  window.addEventListener("errorLog", handleError);
  return () => {
    unsubscribe();
    window.removeEventListener("errorLog", handleError);
    if (isInitialized) posthog.reset();
  };
}

function initializePosthog(projectKey: string) {
  const isSensitiveLanding = isSensitiveCapturePath(window.location.pathname);
  posthog.init(projectKey, {
    api_host: "https://us.i.posthog.com",
    autocapture: !isSensitiveLanding,
    disable_session_recording: isSensitiveLanding,
    disable_capture_url_hashes: true,
    before_send: redactPosthogEvent,
    session_recording: {
      maskTextSelector: ".email, .sensitive, .userdata"
    }
  });
}
