import { gunzipSync } from "node:zlib";
import { writable } from "svelte/store";
import { afterAll, describe, expect, it, vi } from "vitest";

const wire = vi.hoisted(() => {
  const requests: Array<{ url: string; body: unknown }> = [];
  let heldCaptureResponse: Promise<Response> | undefined;
  /** Remote config and flags that turn on session replay and console Logs. */
  const remoteConfig = JSON.stringify({
    autocapture_opt_out: false,
    heatmaps: true,
    sessionRecording: { endpoint: "/s/" },
    logs: { captureConsoleLogs: true },
    featureFlags: {},
    flags: {}
  });
  const fetchMock = async (input: unknown, init?: { body?: unknown }) => {
    const url = String(input);
    requests.push({ url, body: init?.body });
    if (heldCaptureResponse && /\/e\/(?:\?|$)/.test(url)) {
      const response = heldCaptureResponse;
      heldCaptureResponse = undefined;
      return response;
    }
    return new Response(remoteConfig, {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };
  globalThis.fetch = fetchMock as typeof fetch;
  Object.defineProperty(globalThis.navigator, "sendBeacon", {
    configurable: true,
    value: (url: string, body: unknown) => {
      requests.push({ url, body });
      return true;
    }
  });
  return {
    requests,
    holdNextCapture() {
      let respond!: (response: Response) => void;
      heldCaptureResponse = new Promise((resolve) => {
        respond = resolve;
      });
      return () => {
        heldCaptureResponse = undefined;
        respond(new Response("{}", { status: 500 }));
      };
    }
  };
});

import posthog from "posthog-js";
import "posthog-js/dist/logs.js";
import "posthog-js/dist/posthog-recorder.js";
import {
  installPosthogTelemetry,
  setPosthogUserIdentity
} from "@nucleum/client/runtime/telemetry/posthog";

(window as any).__PosthogExtensions__.loadExternalDependency = (
  _instance: unknown,
  _kind: string,
  callback: (error?: unknown) => void
) => callback();
const initializeLogs = vi.spyOn(
  (window as any).__PosthogExtensions__.logs,
  "initializeLogs"
);

const PROJECT_KEY = "test-posthog-project-key";
const ORIGIN = window.location.origin;
const LINK_TOKEN = "test-link-token";
const OAUTH_CODE = "test-oauth-code";
const OAUTH_STATE = "test-oauth-state";
const SESSION_TOKEN = "test-session-token";
const SECRETS = [LINK_TOKEN, OAUTH_CODE, OAUTH_STATE, SESSION_TOKEN];
const PREVIOUS_ACCOUNT = "00000000-0000-4000-8000-000000000003";

/** Read the browser's beacon Blob in environments without Blob.arrayBuffer. */
function readBlob(body: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(body);
  });
}

async function decodeBody(body: unknown): Promise<string> {
  if (body === undefined || body === null) return "";
  if (typeof body === "string") return decodeBase64Form(body);
  const bytes =
    body instanceof Blob
      ? new Uint8Array(await readBlob(body))
      : body instanceof ArrayBuffer || ArrayBuffer.isView(body)
        ? new Uint8Array(body instanceof ArrayBuffer ? body : body.buffer)
        : new TextEncoder().encode(String(body));
  if (bytes[0] === 0x1f && bytes[1] === 0x8b)
    return gunzipSync(bytes).toString("utf8");
  return decodeBase64Form(new TextDecoder().decode(bytes));
}

/** Decodes the `data=<base64>` form the SDK uses with base64 compression. */
function decodeBase64Form(text: string) {
  if (!text.startsWith("data=")) return text;
  const encoded = decodeURIComponent(text.slice("data=".length));
  return Buffer.from(encoded, "base64").toString("utf8");
}

/** Adds the gzip-compressed rrweb data inside replay batches to the body text. */
function expandReplayData(body: string) {
  const expanded: string[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      for (const entry of Object.values(value)) {
        if (typeof entry === "string" && entry.startsWith("\u001f\u008b"))
          expanded.push(
            gunzipSync(Buffer.from(entry, "latin1")).toString("utf8")
          );
        else visit(entry);
      }
    }
  };
  try {
    visit(JSON.parse(body));
  } catch {
    return body;
  }
  return [body, ...expanded].join("\n");
}

async function sentPayloads() {
  return Promise.all(
    wire.requests.map(async ({ url, body }) => ({
      url,
      body: expandReplayData(await decodeBody(body))
    }))
  );
}

type SentEvent = { event: string; properties: Record<string, unknown> };

async function sentEventsSince(start: number): Promise<SentEvent[]> {
  const bodies = await Promise.all(
    wire.requests.slice(start).map(({ body }) => decodeBody(body))
  );
  return bodies.flatMap((body) => {
    try {
      const sent = JSON.parse(body);
      return [sent.batch ?? sent].flat();
    } catch {
      return [];
    }
  });
}

function navigate(path: string, pathname: ReturnType<typeof writable<string>>) {
  window.history.replaceState({}, "", path);
  pathname.set(new URL(path, ORIGIN).pathname);
}

async function waitForSentEvents(
  start: number,
  check: (names: string[]) => void
): Promise<SentEvent[]> {
  let events: SentEvent[] = [];
  await vi.waitFor(
    async () => {
      events = await sentEventsSince(start);
      check(events.map(({ event }) => event));
    },
    { timeout: 10_000, interval: 100 }
  );
  return events;
}

function installWireTelemetryAt(path: string) {
  vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", PROJECT_KEY);
  const pathname = writable("/");
  navigate(path, pathname);
  const consent = writable(true);
  const dispose = installPosthogTelemetry(consent, pathname);
  return { pathname, consent, dispose };
}

describe("PostHog on the wire (real posthog-js)", () => {
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("sends no link token, OAuth value or session token in any request", async () => {
    const init = posthog.init.bind(posthog);
    const initSpy = vi.spyOn(posthog, "init").mockImplementationOnce(
      (key, config, name) =>
        init(key, {
          ...config,
          loaded: (instance) => {
            instance.register({
              distinct_id: PREVIOUS_ACCOUNT,
              $device_id: PREVIOUS_ACCOUNT,
              $user_state: "identified",
              $initial_person_info: {
                r: `${ORIGIN}/oauth/google?code=${OAUTH_CODE}`,
                u: `${ORIGIN}/oauth/google?%63ode=${OAUTH_CODE}&state=${OAUTH_STATE}#token=${LINK_TOKEN}`
              },
              $stored_person_properties: { authToken: SESSION_TOKEN }
            });
            if (config?.loaded) {
              posthog.config.loaded = config.loaded;
              config.loaded(instance);
            }
          }
        }, name)
    );
    const { pathname, consent, dispose } = installWireTelemetryAt(
      `/oauth/google?code=${OAUTH_CODE}&state=${OAUTH_STATE}`
    );

    expect(wire.requests).toHaveLength(0);
    expect(posthog.__loaded).toBeFalsy();

    const highlighted = document.createElement("pre");
    const key = document.createElement("span");
    const value = document.createElement("span");
    key.textContent = "oauthCode=";
    value.textContent = OAUTH_CODE;
    highlighted.append(key, value);
    document.body.append(highlighted);

    navigate("/notes?id=1", pathname);
    expect(posthog.__loaded).toBe(true);
    expect(initSpy).toHaveBeenCalledOnce();
    initSpy.mockRestore();
    posthog.reloadFeatureFlags();
    await vi.waitFor(
      () => {
        expect(wire.requests.some(({ url }) => url.includes("/flags"))).toBe(
          true
        );
        expect(posthog.sessionRecordingStarted()).toBe(true);
        expect(posthog.autocapture?.isEnabled).toBe(true);
        expect(posthog.heatmaps?.isEnabled).toBe(true);
        expect(posthog.get_property("$logs_capture_enabled_server_side")).toBe(
          true
        );
        expect(initializeLogs).toHaveBeenCalled();
      },
      { timeout: 5000 }
    );

    navigate(`/notes?id=1&token=${SESSION_TOKEN}`, pathname);
    console.info("log probe on an ordinary route");
    const note = document.createElement("p");
    note.textContent = "replayed note text";
    document.body.append(note);

    window.dispatchEvent(
      new CustomEvent("errorLog", {
        detail: {
          message: {
            at: "Network error",
            params: { authToken: SESSION_TOKEN }
          }
        }
      })
    );

    navigate(`/share?id=1#token=${LINK_TOKEN}`, pathname);
    expect(posthog.sessionRecordingStarted()).toBe(false);
    expect(posthog.autocapture?.isEnabled).toBe(false);
    expect(posthog.heatmaps?.isEnabled).toBe(false);
    console.info(`opened ${ORIGIN}/share?id=1#token=${LINK_TOKEN}`);
    const button = document.createElement("button");
    button.textContent = "Copy link";
    document.body.append(button);
    button.click();
    window.dispatchEvent(
      new CustomEvent("errorLog", {
        detail: { message: `share failed #token=${LINK_TOKEN}` }
      })
    );

    navigate("/notes?id=1", pathname);
    expect(posthog.sessionRecordingStarted()).toBe(true);
    expect(posthog.autocapture?.isEnabled).toBe(true);
    expect(posthog.heatmaps?.isEnabled).toBe(true);
    value.textContent = SESSION_TOKEN;
    const replayProbe = document.createElement("p");
    replayProbe.textContent = `replayed after the share page (oauthCode=${OAUTH_CODE})`;
    replayProbe.setAttribute("data-auth-token", SESSION_TOKEN);
    document.body.append(replayProbe);
    note.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    posthog.capture("wire-probe", {}, { send_instantly: true });

    await vi.waitFor(
      async () => {
        const payloads = await sentPayloads();
        const bodies = payloads.map(({ body }) => body).join();
        expect(bodies).toContain("wire-probe");
        expect(bodies).toContain("$exception");
        const replays = payloads.filter(({ url }) => url.includes("/s/"));
        expect(replays.map(({ body }) => body).join()).toContain(
          "replayed after the share page"
        );
      },
      { timeout: 10_000, interval: 100 }
    );
    (posthog as any).logs.flushLogs("fetch");
    navigate(`/oauth/google?code=${OAUTH_CODE}`, pathname);
    consent.set(false);
    consent.set(true);
    expect(posthog.autocapture?.isEnabled).toBe(false);
    expect(posthog.heatmaps?.isEnabled).toBe(false);
    expect(posthog.sessionRecordingStarted()).toBe(false);
    navigate("/notes", pathname);
    expect(posthog.autocapture?.isEnabled).toBe(true);
    expect(posthog.heatmaps?.isEnabled).toBe(true);
    dispose();
    highlighted.remove();

    const payloads = await sentPayloads();
    for (const { url, body } of payloads)
      for (const secret of [...SECRETS, PREVIOUS_ACCOUNT]) {
        expect(url).not.toContain(secret);
        expect(body).not.toContain(secret);
      }
    const flags = payloads.find(({ url }) => url.includes("/flags"));
    expect(flags?.body).toContain("$initial_current_url");
    expect(flags?.body).toContain(PROJECT_KEY);
    expect(payloads.some(({ url }) => url.includes("/i/v1/logs"))).toBe(false);
  }, 20_000);

  it.each(["revoke", "dispose"] as const)(
    "drops queued requests on %s and sends after an authorized remount",
    async (stop) => {
      const start = wire.requests.length;
      const installation = installWireTelemetryAt("/notes?id=4");
      const queued = `queued-before-${stop}`;
      const fresh = `queued-after-${stop}`;
      const retry = `retry-before-${stop}`;
      const failPending = wire.holdNextCapture();
      try {
        posthog.capture(retry, {}, { send_instantly: true });
        await waitForSentEvents(start, (names) => expect(names).toContain(retry));
        expect(posthog.capture(queued)).toBeDefined();
        const beforeStop = await sentEventsSince(start);
        expect(beforeStop.map(({ event }) => event)).not.toContain(queued);
        if (stop === "revoke") {
          const storedConsentKey = `__ph_opt_in_out_${PROJECT_KEY}`;
          const priorValue = localStorage.getItem(storedConsentKey);
          installation.consent.set(false);
          expect(localStorage.getItem(storedConsentKey)).toBe(priorValue);
        } else installation.dispose();
        expect(posthog.is_capturing()).toBe(false);
        window.dispatchEvent(new Event("pagehide"));
      } finally {
        installation.dispose();
        failPending();
      }

      const remount = installWireTelemetryAt("/notes?id=5");
      try {
        expect(posthog.capture(fresh)).toBeDefined();
        await waitForSentEvents(start, (names) => expect(names).toContain(fresh));
        window.dispatchEvent(new Event("pagehide"));
        const sent = (await sentEventsSince(start)).map(({ event }) => event);
        expect(sent).not.toContain(queued);
        expect(sent.filter((name) => name === retry)).toHaveLength(1);
      } finally {
        remount.dispose();
      }
    },
    20_000
  );

  it("keeps the SDK session identifiers on sent pageviews and replay batches", async () => {
    const sentBefore = wire.requests.length;
    const { dispose } = installWireTelemetryAt("/notes?id=2");
    await vi.waitFor(
      () => expect(posthog.sessionRecordingStarted()).toBe(true),
      { timeout: 5000 }
    );
    posthog.capture("$pageview", {}, { send_instantly: true });
    const note = document.createElement("p");
    note.textContent = "session identifier probe";
    document.body.append(note);

    const events = await waitForSentEvents(sentBefore, (names) =>
      expect(names).toEqual(expect.arrayContaining(["$pageview", "$snapshot"]))
    );
    dispose();

    const sessionId = posthog.get_session_id();
    expect(sessionId).toEqual(expect.any(String));
    for (const name of ["$pageview", "$snapshot"]) {
      const sent = events.find(({ event }) => event === name);
      expect(sent?.properties.$session_id).toBe(sessionId);
      expect(sent?.properties.$window_id).toEqual(expect.any(String));
      expect(sent?.properties.$window_id).not.toBe("[redacted]");
    }
  }, 20_000);

  it("sends events after an identified account context ends without its id", async () => {
    const accountId = "00000000-0000-4000-8000-000000000001";
    const sentBefore = wire.requests.length;
    const { dispose } = installWireTelemetryAt("/notes?id=3");
    const release = setPosthogUserIdentity({ id: accountId });
    expect(posthog.get_distinct_id()).toBe(accountId);

    release();
    posthog.capture("after-account-ends", {}, { send_instantly: true });
    const events = await waitForSentEvents(sentBefore, (names) =>
      expect(names).toContain("after-account-ends")
    );
    dispose();

    const sent = events.find(({ event }) => event === "after-account-ends");
    expect(sent?.properties.distinct_id).toEqual(expect.any(String));
    expect(sent?.properties.distinct_id).not.toBe(accountId);
    expect(JSON.stringify(sent)).not.toContain(accountId);
  }, 20_000);

  it.each(["anonymous", "identified"] as const)(
    "keeps the persisted %s visitor when it belongs to this installation",
    async (userState) => {
      const { dispose } = installWireTelemetryAt("/notes?id=6");
      const distinctId = "00000000-0000-4000-8000-000000000006";
      const deviceId = "00000000-0000-4000-8000-000000000007";
      const release =
        userState === "identified"
          ? setPosthogUserIdentity({ id: distinctId })
          : undefined;
      const { loaded } = posthog.config;
      const name = `continuity-${userState}`;
      const fixtureConfig = {
        persistence_name: name,
        persistence: "localStorage",
        capture_pageview: false,
        disable_session_recording: true
      } as const;
      const seed = posthog.init(PROJECT_KEY, fixtureConfig, `${name}-seed`);
      seed.register({
        distinct_id: distinctId,
        $device_id: deviceId,
        $user_state: userState
      });
      await seed.shutdown();
      const start = wire.requests.length;
      let prepared = false;
      const visitor = posthog.init(
        PROJECT_KEY,
        {
          ...fixtureConfig,
          loaded(instance) {
            loaded(instance);
            prepared = true;
          }
        },
        `${name}-capture`
      );
      try {
        await vi.waitFor(() => expect(prepared).toBe(true));
        expect(visitor.get_distinct_id()).toBe(distinctId);
        visitor.capture(name, {}, { send_instantly: true });
        const events = await waitForSentEvents(start, (names) =>
          expect(names).toContain(name)
        );
        expect(events.find(({ event }) => event === name)?.properties).toMatchObject(
          { distinct_id: distinctId, $device_id: deviceId }
        );
      } finally {
        await visitor.shutdown();
        release?.();
        dispose();
      }
    },
    20_000
  );
});
