import { gunzipSync } from "node:zlib";
import { derived, writable } from "svelte/store";
import { afterAll, describe, expect, it, vi } from "vitest";

const wire = vi.hoisted(() => {
  const requests: Array<{ url: string; body: unknown }> = [];
  let heldCaptureResponse: Promise<Response> | undefined;
  let heldPath = /\/e\/(?:\?|$)/;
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
    if (heldCaptureResponse && heldPath.test(url)) {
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
    holdNextCapture(path = /\/e\/(?:\?|$)/) {
      heldPath = path;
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

let holdDeadClickLoad: ((callback: () => void) => void) | undefined;
(window as any).__PosthogExtensions__.loadExternalDependency = (
  _instance: unknown,
  kind: string,
  callback: (error?: unknown) => void
) => {
  if (kind === "dead-clicks-autocapture" && holdDeadClickLoad)
    holdDeadClickLoad(callback);
  else callback();
};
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

function expectCollectors(enabled: boolean) {
  expect(posthog.sessionRecordingStarted()).toBe(enabled);
  expect(posthog.autocapture?.isEnabled).toBe(enabled);
  expect(posthog.heatmaps?.isEnabled).toBe(enabled);
}

function installWireTelemetryAt(path: string, ready = writable(true)) {
  vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", PROJECT_KEY);
  const pathname = writable("/");
  navigate(path, pathname);
  const consent = writable(true);
  const authorized = derived([consent, ready], ([enabled, known]) => enabled && known);
  const dispose = installPosthogTelemetry(authorized, pathname);
  return { pathname, consent, dispose };
}

describe("PostHog on the wire (real posthog-js)", () => {
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("sends no link token, OAuth value or session token in any request", async () => {
    const seed = posthog.init(PROJECT_KEY, {
      advanced_disable_flags: true,
      capture_pageview: false,
      disable_session_recording: true
    }, "wire-seed");
    seed.register({
      distinct_id: PREVIOUS_ACCOUNT,
      $device_id: "test-returning-device",
      $user_state: "identified",
      $initial_person_info: {
        r: `${ORIGIN}/oauth/google?code=${OAUTH_CODE}`,
        u: `${ORIGIN}/notes?persisted=yes&%63ode=${OAUTH_CODE}&state=${OAUTH_STATE}#token=${LINK_TOKEN}`
      },
      $stored_person_properties: { authToken: SESSION_TOKEN }
    });
    const session = seed.get_session_id();
    await seed.shutdown();
    const start = wire.requests.length;
    const ready = writable(false);
    const { pathname, dispose } = installWireTelemetryAt(
      `/oauth/google?code=${OAUTH_CODE}&state=${OAUTH_STATE}`, ready
    );
    navigate("/notes?id=1", pathname);
    expect(wire.requests).toHaveLength(start);
    expect(posthog.__loaded).toBeFalsy();

    const probes = document.createElement("section");
    probes.innerHTML = `<pre class="sensitive" title="${LINK_TOKEN}"></pre><pre class="ph-mask"><span>oauthCode=</span><span>${OAUTH_CODE}</span></pre><section class="ph-mask"><div><p>oauthState=</p></div><div><p>${OAUTH_STATE}</p></div></section>`;
    const longText = "An ordinary paragraph stays readable. ".repeat(20).trim();
    const manyNodes = Array.from({ length: 80 }, (_, i) => `Ordinary item ${i}.`);
    probes.insertAdjacentHTML("beforeend", `<p>${longText}</p><div>${
      manyNodes.map((text) => `<span>${text}</span>`).join("")
    }</div>`);
    document.body.append(probes);

    const release = setPosthogUserIdentity({ id: PREVIOUS_ACCOUNT });
    navigate("/oauth/google", pathname);
    ready.set(true);
    expect(posthog.__loaded).toBeFalsy();
    navigate("/notes?id=1", pathname);
    expect(posthog.get_distinct_id()).toBe(PREVIOUS_ACCOUNT);
    expect(posthog.get_property("$device_id")).toBe("test-returning-device");
    expect(posthog.get_session_id()).toBe(session);
    const bodyText = vi.spyOn(document.body, "textContent", "get");
    for (const span of probes.querySelectorAll("span"))
      posthog.config.session_recording.maskTextFn?.(span.textContent!, span);
    expect(bodyText).not.toHaveBeenCalled();
    bodyText.mockRestore();
    await vi.waitFor(
      () => {
        expect(wire.requests.some(({ url }) => url.includes("/flags"))).toBe(
          true
        );
        expectCollectors(true);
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
    expectCollectors(false);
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
    expectCollectors(true);
    probes.querySelector("pre")!.title = SESSION_TOKEN;
    probes.querySelector("pre.ph-mask span:last-child")!.textContent = SESSION_TOKEN;
    probes.querySelector("section.ph-mask div:last-child p")!.textContent = LINK_TOKEN;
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
        const replay = replays.map(({ body }) => body).join();
        expect(replay).toContain("replayed after the share page");
        expect(replay).toContain(longText);
        for (const text of manyNodes) expect(replay).toContain(text);
        expect(replay).toContain('"type":2');
        expect(replay).toContain('"type":3');
      },
      { timeout: 10_000, interval: 100 }
    );
    (posthog as any).logs.flushLogs("fetch");
    dispose();
    release();
    probes.remove();

    const payloads = await sentPayloads();
    for (const { url, body } of payloads.slice(start))
      for (const secret of SECRETS) {
        expect(url).not.toContain(secret);
        expect(body).not.toContain(secret);
      }
    const flags = payloads.slice(start).find(({ url }) => url.includes("/flags"));
    expect(flags?.body).toContain("persisted=yes");
    expect(flags?.body).toContain("$initial_current_url");
    expect(flags?.body).toContain(PROJECT_KEY);
    expect(payloads.some(({ url }) => url.includes("/i/v1/logs"))).toBe(false);
  }, 20_000);

  it("drops heatmap points and delayed dead clicks across a consent cycle", async () => {
    const start = wire.requests.length;
    const pendingLoads: Array<() => void> = [];
    holdDeadClickLoad = (callback) => pendingLoads.push(callback);
    const { consent, dispose } = installWireTelemetryAt("/notes?collector=wire");
    const before = document.createElement("button");
    const disabled = document.createElement("button");
    const fresh = document.createElement("button");
    before.textContent = "collector before revocation";
    disabled.textContent = "collector while disabled";
    fresh.textContent = "collector after reauthorization";
    document.body.append(before, disabled, fresh);
    const click = (target: HTMLElement, clientX: number) =>
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX, clientY: 7 }));
    try {
      posthog.deadClicksAutocapture?.onRemoteConfig({
        ok: true,
        config: {
          captureDeadClicks: true,
          supportedCompression: [],
          toolbarParams: {},
          toolbarVersion: "toolbar",
          isAuthenticated: false,
          siteApps: []
        }
      });
      expect(pendingLoads.length).toBeGreaterThanOrEqual(2);
      click(before, 101);
      consent.set(false);
      await import("posthog-js/dist/dead-clicks-autocapture.js");
      for (const complete of pendingLoads) complete();
      click(disabled, 202);
      consent.set(true);
      click(before, 101);
      consent.set(false);
      consent.set(true);
      click(fresh, 303);

      const events = await waitForSentEvents(start, (names) =>
        expect(names).toEqual(expect.arrayContaining(["$$heatmap", "$dead_click"]))
      );
      const heatmaps = events.filter(({ event }) => event === "$$heatmap");
      const points = heatmaps.flatMap(({ properties }) =>
        Object.values(properties.$heatmap_data as Record<string, { x: number }[]>).flat()
      );
      expect([...new Set(points.map(({ x }) => x))]).toEqual([303]);
      const deadClicks = JSON.stringify(events.filter(({ event }) => event === "$dead_click"));
      expect(deadClicks).toContain(fresh.textContent);
      expect(deadClicks).not.toContain(disabled.textContent);
      expect(deadClicks).not.toContain(before.textContent);
    } finally {
      holdDeadClickLoad = undefined;
      dispose();
      before.remove();
      disabled.remove();
      fresh.remove();
    }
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
      const flags = /\/flags\//;
      const countFlags = () => wire.requests.filter(({ url }) => flags.test(url)).length;
      const beforeFlags = countFlags();
      let finishFlags: (() => void) | undefined;
      try {
        posthog.capture(retry, {}, { send_instantly: true });
        await waitForSentEvents(start, (names) => expect(names).toContain(retry));
        finishFlags = wire.holdNextCapture(flags);
        posthog.reloadFeatureFlags();
        await vi.waitFor(() => expect(countFlags()).toBeGreaterThan(beforeFlags));
        expect(posthog.capture(queued)).toBeDefined();
        expect(posthog.capture("$snapshot", { $snapshot_data: [{ type: 5, data: { tag: queued } }] }, {
          _batchKey: "recordings", _url: "/s/"
        })).toBeDefined();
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
        expect(countFlags()).toBeGreaterThan(beforeFlags + 1);
        window.dispatchEvent(new Event("pagehide"));
        const sent = await sentEventsSince(start);
        expect(JSON.stringify(sent)).not.toContain(queued);
        expect(sent.filter(({ event }) => event === retry)).toHaveLength(1);
      } finally {
        finishFlags?.();
        remount.dispose();
      }
    },
    20_000
  );

  it("masks split credentials in code and private Markdown on an ordinary route", async () => {
    const start = wire.requests.length;
    const { dispose } = installWireTelemetryAt("/notes?id=4");
    const longText = "A benign note paragraph stays byte-identical. ".repeat(20).trim();
    const manyNodes = Array.from({ length: 80 }, (_, i) => `Benign node ${i}.`);
    const block = document.createElement("section");
    block.innerHTML = `<pre class="hljs"><code class="language-json">{<span class="hljs-attr">"access_token"</span>: <span class="hljs-string">"${SESSION_TOKEN}"</span>, <span class="hljs-attr">"oauthCode"</span>: <span class="hljs-string">"${OAUTH_CODE}"</span>}</code></pre><div class="userdata"><p><span>oauthState=</span><span>${OAUTH_STATE}</span></p></div><p>${longText}</p><div>${
      manyNodes.map((text) => `<span>${text}</span>`).join("")
    }</div>`;
    document.body.append(block);
    const replay = async () =>
      (await sentPayloads()).slice(start)
        .filter(({ url }) => url.includes("/s/"))
        .map(({ body }) => body).join();
    try {
      await vi.waitFor(async () => {
        const sent = await replay();
        expect(sent).toContain('"type":2');
        expect(sent).toContain(longText);
      }, { timeout: 10_000, interval: 100 });
      block.querySelector(".hljs-string")!.textContent = `"${LINK_TOKEN}"`;
      block.querySelector(".userdata span:last-child")!.textContent = LINK_TOKEN;
      const marker = document.createElement("p");
      marker.textContent = "incremental split probe";
      block.append(marker);
      await vi.waitFor(async () => {
        const sent = await replay();
        expect(sent).toContain('"type":3');
        expect(sent).toContain("incremental split probe");
      }, { timeout: 10_000, interval: 100 });
    } finally {
      dispose();
      block.remove();
    }

    const sent = await replay();
    for (const secret of SECRETS) expect(sent).not.toContain(secret);
    expect(sent).toContain(longText);
    for (const text of manyNodes) expect(sent).toContain(text);
  }, 20_000);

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

  it.each(["anonymous", "stale"])("reconciles a persisted %s visitor", async (kind) => {
    const { dispose } = installWireTelemetryAt("/notes");
    const options = {
      persistence_name: kind,
      persistence: "localStorage",
      capture_pageview: false,
      disable_session_recording: true
    } as const;
    const seed = posthog.init(PROJECT_KEY, options, `${kind}-seed`);
    seed.register({
      distinct_id: PREVIOUS_ACCOUNT,
      $user_state: kind === "stale" ? "identified" : "anonymous"
    });
    await seed.shutdown();
    const start = wire.requests.length;
    const visitor = posthog.init(PROJECT_KEY, {
      ...options,
      loaded: posthog.config.loaded
    }, `${kind}-capture`);
    try {
      visitor.capture(kind, {}, { send_instantly: true });
      await waitForSentEvents(start, (names) => expect(names).toContain(kind));
      const bodies = (await sentPayloads()).slice(start).map(({ body }) => body).join();
      expect(bodies.includes(PREVIOUS_ACCOUNT)).toBe(kind === "anonymous");
    } finally {
      await visitor.shutdown();
      dispose();
    }
  }, 20_000);
});
