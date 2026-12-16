import { gunzipSync } from "node:zlib";
import { writable } from "svelte/store";
import { afterAll, describe, expect, it, vi } from "vitest";

const wire = vi.hoisted(() => {
  const requests: Array<{ url: string; body: unknown }> = [];
  /** Remote config and flags that turn on session replay and console Logs. */
  const remoteConfig = JSON.stringify({
    sessionRecording: { endpoint: "/s/" },
    logs: { captureConsoleLogs: true },
    featureFlags: {},
    flags: {}
  });
  const fetchMock = async (input: unknown, init?: { body?: unknown }) => {
    requests.push({ url: String(input), body: init?.body });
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
  return { requests };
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

async function decodeBody(body: unknown): Promise<string> {
  if (body === undefined || body === null) return "";
  if (typeof body === "string") return decodeBase64Form(body);
  const bytes =
    body instanceof Blob
      ? new Uint8Array(await body.arrayBuffer())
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

describe("PostHog on the wire (real posthog-js)", () => {
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("sends no link token, OAuth value or session token in any request", async () => {
    vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", PROJECT_KEY);
    localStorage.setItem(
      `ph_${PROJECT_KEY}_posthog`,
      JSON.stringify({
        distinct_id: "test-distinct-id",
        $initial_person_info: {
          r: `${ORIGIN}/oauth/google?code=${OAUTH_CODE}`,
          u: `${ORIGIN}/oauth/google?%63ode=${OAUTH_CODE}&state=${OAUTH_STATE}#token=${LINK_TOKEN}`
        },
        $stored_person_properties: { authToken: SESSION_TOKEN }
      })
    );
    const pathname = writable("/");
    navigate(`/oauth/google?code=${OAUTH_CODE}&state=${OAUTH_STATE}`, pathname);
    const dispose = installPosthogTelemetry(writable(true), pathname);

    expect(wire.requests).toHaveLength(0);
    expect(posthog.__loaded).toBeFalsy();

    navigate("/notes?id=1", pathname);
    expect(posthog.__loaded).toBe(true);
    posthog.reloadFeatureFlags();
    await vi.waitFor(
      () => {
        expect(wire.requests.some(({ url }) => url.includes("/flags"))).toBe(
          true
        );
        expect(posthog.sessionRecordingStarted()).toBe(true);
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
    note.textContent = "replayed after the share page";
    note.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    posthog.capture("wire-probe", {}, { send_instantly: true });

    await vi.waitFor(
      async () => {
        const payloads = await sentPayloads();
        const bodies = payloads.map(({ body }) => body).join();
        expect(bodies).toContain("wire-probe");
        expect(bodies).toContain("$exception");
        expect(bodies).toContain("replayed after the share page");
        expect(payloads.some(({ url }) => url.includes("/s/"))).toBe(true);
      },
      { timeout: 10_000, interval: 100 }
    );
    (posthog as any).logs.flushLogs("fetch");
    dispose();

    const payloads = await sentPayloads();
    for (const { url, body } of payloads)
      for (const secret of SECRETS) {
        expect(url).not.toContain(secret);
        expect(body).not.toContain(secret);
      }
    const flags = payloads.find(({ url }) => url.includes("/flags"));
    expect(flags?.body).toContain("$initial_current_url");
    expect(flags?.body).toContain(PROJECT_KEY);
    expect(payloads.some(({ url }) => url.includes("/i/v1/logs"))).toBe(false);
  }, 20_000);

  it("keeps the SDK session identifiers on sent pageviews and replay batches", async () => {
    vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", PROJECT_KEY);
    const sentBefore = wire.requests.length;
    const pathname = writable("/");
    navigate("/notes?id=2", pathname);
    const dispose = installPosthogTelemetry(writable(true), pathname);
    await vi.waitFor(
      () => expect(posthog.sessionRecordingStarted()).toBe(true),
      { timeout: 5000 }
    );
    posthog.capture("$pageview", {}, { send_instantly: true });
    const note = document.createElement("p");
    note.textContent = "session identifier probe";
    document.body.append(note);

    let events: SentEvent[] = [];
    await vi.waitFor(
      async () => {
        events = await sentEventsSince(sentBefore);
        expect(events.map(({ event }) => event)).toEqual(
          expect.arrayContaining(["$pageview", "$snapshot"])
        );
      },
      { timeout: 10_000, interval: 100 }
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
    vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", PROJECT_KEY);
    const accountId = "00000000-0000-4000-8000-000000000001";
    const sentBefore = wire.requests.length;
    const pathname = writable("/");
    navigate("/notes?id=3", pathname);
    const dispose = installPosthogTelemetry(writable(true), pathname);
    const release = setPosthogUserIdentity({ id: accountId });
    expect(posthog.get_distinct_id()).toBe(accountId);

    release();
    posthog.capture("after-account-ends", {}, { send_instantly: true });
    let events: SentEvent[] = [];
    await vi.waitFor(
      async () => {
        events = await sentEventsSince(sentBefore);
        expect(events.map(({ event }) => event)).toContain(
          "after-account-ends"
        );
      },
      { timeout: 10_000, interval: 100 }
    );
    dispose();

    const sent = events.find(({ event }) => event === "after-account-ends");
    expect(sent?.properties.distinct_id).toEqual(expect.any(String));
    expect(sent?.properties.distinct_id).not.toBe(accountId);
    expect(JSON.stringify(sent)).not.toContain(accountId);
  }, 20_000);
});
