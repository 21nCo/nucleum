import { gunzipSync } from "node:zlib";
import { writable } from "svelte/store";
import { afterAll, describe, expect, it, vi } from "vitest";

const wire = vi.hoisted(() => {
  const requests: Array<{ url: string; body: unknown }> = [];
  const fetchMock = async (input: unknown, init?: { body?: unknown }) => {
    requests.push({ url: String(input), body: init?.body });
    return new Response("{}", {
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
import { installPosthogTelemetry } from "@nucleum/client/runtime/telemetry/posthog";

const PROJECT_KEY = "test-posthog-project-key";
const ORIGIN = window.location.origin;
const LINK_TOKEN = "test-link-token";
const OAUTH_CODE = "test-oauth-code";
const OAUTH_STATE = "test-oauth-state";
const SESSION_TOKEN = "test-session-token";
const SECRETS = [LINK_TOKEN, OAUTH_CODE, OAUTH_STATE, SESSION_TOKEN];

async function decodeBody(body: unknown): Promise<string> {
  if (body === undefined || body === null) return "";
  if (typeof body === "string") return body;
  const bytes =
    body instanceof Blob
      ? new Uint8Array(await body.arrayBuffer())
      : body instanceof ArrayBuffer || ArrayBuffer.isView(body)
        ? new Uint8Array(body instanceof ArrayBuffer ? body : body.buffer)
        : new TextEncoder().encode(String(body));
  if (bytes[0] === 0x1f && bytes[1] === 0x8b)
    return gunzipSync(bytes).toString("utf8");
  return new TextDecoder().decode(bytes);
}

async function sentPayloads() {
  return Promise.all(
    wire.requests.map(async ({ url, body }) => ({
      url,
      body: await decodeBody(body)
    }))
  );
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

    await new Promise((resolve) => setTimeout(resolve, 50));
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
      },
      { timeout: 5000 }
    );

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
    posthog.capture("wire-probe", {}, { send_instantly: true });

    await vi.waitFor(
      async () => {
        const bodies = (await sentPayloads()).map(({ body }) => body).join();
        expect(bodies).toContain("wire-probe");
        expect(bodies).toContain("$exception");
      },
      { timeout: 8000, interval: 100 }
    );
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
  }, 15_000);
});
