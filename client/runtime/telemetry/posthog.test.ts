import type { CaptureResult } from "posthog-js";
import { writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const posthogMock = vi.hoisted(() => ({
  init: vi.fn(),
  reset: vi.fn(),
  captureException: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  has_opted_out_capturing: vi.fn(() => false)
}));
vi.mock("posthog-js", () => ({ default: posthogMock }));

import { installPosthogTelemetry } from "@nucleum/client/runtime/telemetry/posthog";
import { redactPosthogEvent } from "@nucleum/client/runtime/telemetry/posthog-redaction";

const LINK_TOKEN = "test-link-token";
const OAUTH_CODE = "test-oauth-code";
const OAUTH_STATE = "test-oauth-state";
const ACCESS_TOKEN = "test-access-token";
const SECRETS = [LINK_TOKEN, OAUTH_CODE, OAUTH_STATE, ACCESS_TOKEN];
const ORIGIN = "https://app.example.test";

function event(name: string, properties: Record<string, unknown>) {
  return {
    uuid: "00000000-0000-4000-8000-000000000001",
    event: name,
    properties: { token: "test-posthog-project-key", ...properties }
  } as CaptureResult;
}

function expectNoSecret(value: unknown) {
  const serialized = JSON.stringify(value);
  for (const secret of SECRETS) expect(serialized).not.toContain(secret);
}

function goTo(path: string) {
  window.history.replaceState({}, "", path);
}

describe("PostHog before_send credential filter", () => {
  beforeEach(() => goTo("/"));

  it.each([
    ["public-link token in the fragment", `/share?id=1#token=${LINK_TOKEN}`],
    ["session token query", `/notes?id=1&token=${LINK_TOKEN}`],
    ["OAuth code", `/oauth/google?id=1&code=${OAUTH_CODE}`],
    ["OAuth state", `/oauth/google?id=1&state=${OAUTH_STATE}`],
    ["access token", `/notes?id=1&access_token=${ACCESS_TOKEN}`],
    ["access token in the fragment", `/notes?id=1#access_token=${ACCESS_TOKEN}`]
  ])("strips the %s from every URL property", (_label, path) => {
    const url = `${ORIGIN}${path}`;
    const result = redactPosthogEvent({
      ...event("$pageview", {
        $current_url: url,
        $referrer: url,
        $pathname: "/notes"
      }),
      $set_once: { $initial_current_url: url }
    } as CaptureResult);

    expectNoSecret(result);
    expect(result?.properties.$current_url).toContain("id=1");
    expect(result?.properties.$current_url).not.toContain("#");
    expect(result?.properties.token).toBe("test-posthog-project-key");
  });

  it("redacts every credential in a percent-encoded redirect", () => {
    const redirect = encodeURIComponent(
      `${ORIGIN}/oauth/google?code=${OAUTH_CODE}&state=${OAUTH_STATE}`
    );
    const result = redactPosthogEvent(
      event("$pageview", { $current_url: `${ORIGIN}/notes?next=${redirect}` })
    );
    expectNoSecret(result);
  });

  it("redacts credentials inside exception payloads", () => {
    const result = redactPosthogEvent(
      event("$exception", {
        $exception_list: [
          {
            value: `fetch failed: ${ORIGIN}/share?id=1#token=${LINK_TOKEN}`,
            stacktrace: {
              frames: [{ filename: `${ORIGIN}/oauth/x?code=${OAUTH_CODE}` }]
            }
          }
        ],
        detail: JSON.stringify({
          access_token: ACCESS_TOKEN,
          state: OAUTH_STATE
        })
      })
    );
    expectNoSecret(result);
    expect(result?.event).toBe("$exception");
  });

  it.each(["/share", "/oauth/google", "/oauth/error"])(
    "drops autocapture, heatmap and replay events on %s",
    (path) => {
      goTo(`${path}?id=1`);
      for (const name of [
        "$autocapture",
        "$rageclick",
        "$dead_click",
        "$copy_autocapture",
        "$$heatmap",
        "$snapshot"
      ])
        expect(redactPosthogEvent(event(name, {}))).toBeNull();
      expect(redactPosthogEvent(event("$pageview", {}))).not.toBeNull();
    }
  );

  it("keeps autocapture on other routes, including look-alike paths", () => {
    goTo("/shared-notes");
    expect(
      redactPosthogEvent(event("$autocapture", { $pathname: "/shared-notes" }))
    ).not.toBeNull();
  });

  it("drops an autocapture event recorded on /share but flushed elsewhere", () => {
    goTo("/notes");
    expect(
      redactPosthogEvent(
        event("$autocapture", { $current_url: `${ORIGIN}/share?id=1` })
      )
    ).toBeNull();
  });

  it("drops a replay batch that holds a /share page even after navigation", () => {
    goTo("/notes");
    const result = redactPosthogEvent(
      event("$snapshot", {
        $snapshot_data: [
          {
            type: 4,
            data: { href: `${ORIGIN}/share?id=1#token=${LINK_TOKEN}` }
          }
        ]
      })
    );
    expect(result).toBeNull();
  });

  it("redacts replay metadata elsewhere and leaves compressed DOM data intact", () => {
    goTo("/notes");
    const compressedDom = `binary&code=${OAUTH_CODE}`;
    const result = redactPosthogEvent(
      event("$snapshot", {
        $snapshot_data: [
          { type: 4, data: { href: `${ORIGIN}/notes?token=${LINK_TOKEN}` } },
          { type: 2, cv: "2024-10", data: compressedDom },
          {
            type: 6,
            data: {
              payload: { content: [`GET /api?access_token=${ACCESS_TOKEN}`] }
            }
          }
        ]
      })
    );
    const data = result?.properties.$snapshot_data;
    expect(data[0].data.href).toBe(`${ORIGIN}/notes?token=[redacted]`);
    expect(data[1].data).toBe(compressedDom);
    expectNoSecret(data[2]);
  });
});

describe("installPosthogTelemetry", () => {
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    posthogMock.has_opted_out_capturing.mockReturnValue(false);
    vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", "test-posthog-project-key");
    goTo("/");
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.unstubAllEnvs();
  });

  function emitErrorLog(detail: unknown) {
    window.dispatchEvent(new CustomEvent("errorLog", { detail }));
  }

  it("does not initialise PostHog or capture errors while analytics is off", () => {
    dispose = installPosthogTelemetry(writable(false));
    emitErrorLog({ message: "boom" });

    expect(posthogMock.init).not.toHaveBeenCalled();
    expect(posthogMock.captureException).not.toHaveBeenCalled();
    dispose();
    dispose = undefined;
    expect(posthogMock.reset).not.toHaveBeenCalled();
  });

  it("initialises with the credential filter once analytics turns on", () => {
    const enabled = writable(false);
    dispose = installPosthogTelemetry(enabled);
    enabled.set(true);

    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    expect(posthogMock.init.mock.calls[0][1]).toMatchObject({
      autocapture: true,
      disable_session_recording: false,
      disable_capture_url_hashes: true,
      before_send: redactPosthogEvent
    });
  });

  it.each(["/share?id=1", "/oauth/google?code=x"])(
    "starts without autocapture or session replay on %s",
    (path) => {
      goTo(path);
      dispose = installPosthogTelemetry(writable(true));

      expect(posthogMock.init.mock.calls[0][1]).toMatchObject({
        autocapture: false,
        disable_session_recording: true
      });
    }
  );

  it("opts out when analytics turns off and stops capturing errors", () => {
    const enabled = writable(true);
    dispose = installPosthogTelemetry(enabled);
    enabled.set(false);
    emitErrorLog({ message: "boom" });

    expect(posthogMock.opt_out_capturing).toHaveBeenCalledTimes(1);
    expect(posthogMock.captureException).not.toHaveBeenCalled();
  });

  it("opts back in without an opt-in event when analytics turns on again", () => {
    const enabled = writable(true);
    dispose = installPosthogTelemetry(enabled);
    enabled.set(false);
    posthogMock.has_opted_out_capturing.mockReturnValue(true);
    enabled.set(true);

    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    expect(posthogMock.opt_in_capturing).toHaveBeenCalledWith({
      captureEventName: false
    });
  });

  it.each([
    [{ message: `load ${ORIGIN}/share?id=1#token=${LINK_TOKEN}` }],
    [{ message: { url: `${ORIGIN}/oauth/x?code=${OAUTH_CODE}` } }],
    [
      { error: new Error(`refresh failed access_token=x&state=${OAUTH_STATE}`) }
    ],
    [{ error: { access_token: ACCESS_TOKEN } }]
  ])("redacts error payloads before capture (%#)", (detail) => {
    dispose = installPosthogTelemetry(writable(true));
    emitErrorLog(detail);

    expect(posthogMock.captureException).toHaveBeenCalledTimes(1);
    const payload = posthogMock.captureException.mock.calls[0][0];
    expectNoSecret(payload instanceof Error ? payload.message : payload);
  });

  it("does nothing without a project key", () => {
    vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", "");
    dispose = installPosthogTelemetry(writable(true));
    expect(posthogMock.init).not.toHaveBeenCalled();
  });
});
