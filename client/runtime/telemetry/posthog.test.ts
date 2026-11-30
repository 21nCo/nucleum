import type { CaptureResult } from "posthog-js";
import { writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const posthogMock = vi.hoisted(() => {
  const state = { optedOut: false };
  return {
    state,
    init: vi.fn(),
    reset: vi.fn(),
    captureException: vi.fn(),
    opt_in_capturing: vi.fn(() => {
      state.optedOut = false;
    }),
    opt_out_capturing: vi.fn(() => {
      state.optedOut = true;
    }),
    has_opted_out_capturing: vi.fn(() => state.optedOut),
    persistence: undefined as
      | { props: Record<string, unknown>; register: ReturnType<typeof vi.fn> }
      | undefined
  };
});
vi.mock("posthog-js", () => ({ default: posthogMock }));

import {
  installPosthogTelemetry,
  sanitizePersistedProperties
} from "@nucleum/client/runtime/telemetry/posthog";
import {
  createPosthogCaptureFilter,
  resolveRedactedErrorPayload
} from "@nucleum/client/runtime/telemetry/posthog-redaction";

const LINK_TOKEN = "test-link-token";
const OAUTH_CODE = "test-oauth-code";
const OAUTH_STATE = "test-oauth-state";
const ACCESS_TOKEN = "test-access-token";
const SESSION_TOKEN = "test-session-token";
const SECRETS = [
  LINK_TOKEN,
  OAUTH_CODE,
  OAUTH_STATE,
  ACCESS_TOKEN,
  SESSION_TOKEN
];
const ORIGIN = "https://app.example.test";
const PROJECT_KEY = "test-posthog-project-key";

function event(
  name: string,
  properties: Record<string, unknown>,
  timestamp?: Date
) {
  return {
    uuid: "00000000-0000-4000-8000-000000000001",
    event: name,
    properties: { token: PROJECT_KEY, ...properties },
    ...(timestamp ? { timestamp } : {})
  } as CaptureResult;
}

function expectNoSecret(value: unknown) {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  for (const secret of SECRETS) expect(serialized).not.toContain(secret);
}

function goTo(path: string) {
  window.history.replaceState({}, "", path);
}

function createFilter(start = 0) {
  let clock = start;
  const filter = createPosthogCaptureFilter(() => clock);
  return {
    filter,
    at(ms: number, path: string) {
      clock = ms;
      goTo(path);
      filter.noteRoute(new URL(path, ORIGIN).pathname);
    }
  };
}

describe("PostHog before_send credential filter", () => {
  beforeEach(() => goTo("/"));

  it.each([
    ["public-link token in the fragment", `/share?id=1#token=${LINK_TOKEN}`],
    ["session token query", `/notes?id=1&token=${LINK_TOKEN}`],
    ["OAuth code", `/oauth/google?id=1&code=${OAUTH_CODE}`],
    ["OAuth state", `/oauth/google?id=1&state=${OAUTH_STATE}`],
    ["access token", `/notes?id=1&access_token=${ACCESS_TOKEN}`],
    [
      "access token in the fragment",
      `/notes?id=1#access_token=${ACCESS_TOKEN}`
    ],
    ["percent-encoded code name", `/oauth/google?id=1&%63ode=${OAUTH_CODE}`],
    ["camelCase session token", `/notes?id=1&authToken=${SESSION_TOKEN}`]
  ])("strips the %s from every URL property", (_label, path) => {
    const { filter } = createFilter();
    const url = `${ORIGIN}${path}`;
    const result = filter.beforeSend({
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
    expect(result?.properties.token).toBe(PROJECT_KEY);
  });

  it("redacts every credential in a percent-encoded redirect", () => {
    const { filter } = createFilter();
    const redirect = encodeURIComponent(
      `${ORIGIN}/oauth/google?id=1&code=${OAUTH_CODE}&state=${OAUTH_STATE}`
    );
    const result = filter.beforeSend(
      event("$pageview", { $current_url: `${ORIGIN}/notes?next=${redirect}` })
    );
    expectNoSecret(result);
  });

  it("redacts credential fields by name and keeps the project key", () => {
    const { filter } = createFilter();
    const result = filter.beforeSend(
      event("$exception", {
        authToken: SESSION_TOKEN,
        Authorization: `Bearer ${SESSION_TOKEN}`,
        client_secret: ACCESS_TOKEN,
        password: ACCESS_TOKEN,
        statusCode: 401,
        request: { params: { sessionToken: SESSION_TOKEN }, region: "eu" },
        detail: JSON.stringify({ params: { authToken: SESSION_TOKEN } }),
        header: `Authorization: Bearer ${ACCESS_TOKEN}`
      })
    );

    expectNoSecret(result);
    expect(result?.properties.token).toBe(PROJECT_KEY);
    expect(result?.properties.statusCode).toBe(401);
    expect(result?.properties.request.region).toBe("eu");
  });

  it("redacts credentials inside exception payloads", () => {
    const { filter } = createFilter();
    const result = filter.beforeSend(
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

  it("drops heatmap pages recorded on sensitive routes and redacts the other page keys", () => {
    const { filter } = createFilter();
    goTo("/notes");
    const result = filter.beforeSend(
      event("$$heatmap", {
        $heatmap_data: {
          [`${ORIGIN}/share?id=1#token=${LINK_TOKEN}`]: [{ x: 1, y: 1 }],
          [`${ORIGIN}/notes?code=${OAUTH_CODE}`]: [{ x: 2, y: 2 }]
        }
      })
    );

    expectNoSecret(result);
    const pages = Object.keys(result?.properties.$heatmap_data ?? {});
    expect(pages).toEqual([`${ORIGIN}/notes?code=[redacted]`]);
  });

  it("drops a heatmap batch that only holds sensitive pages", () => {
    const { filter } = createFilter();
    goTo("/notes");
    expect(
      filter.beforeSend(
        event("$$heatmap", {
          $heatmap_data: { [`${ORIGIN}/oauth/google?id=1`]: [{ x: 1, y: 1 }] }
        })
      )
    ).toBeNull();
  });

  it.each(["/share", "/oauth/google", "/oauth/error"])(
    "drops interaction and replay events while on %s",
    (path) => {
      const { filter, at } = createFilter();
      at(1_000, `${path}?id=1`);
      for (const name of [
        "$autocapture",
        "$rageclick",
        "$dead_click",
        "$copy_autocapture",
        "$snapshot"
      ])
        expect(
          filter.beforeSend(
            event(name, { $snapshot_data: [{ type: 3, timestamp: 900 }] })
          )
        ).toBeNull();
      expect(filter.beforeSend(event("$pageview", {}))).not.toBeNull();
    }
  );

  it("keeps autocapture on other routes, including look-alike paths", () => {
    const { filter } = createFilter();
    goTo("/shared-notes");
    expect(
      filter.beforeSend(event("$autocapture", { $pathname: "/shared-notes" }))
    ).not.toBeNull();
  });

  it("drops an interaction recorded on /share but sent after navigation", () => {
    const { filter, at } = createFilter();
    at(1_000, "/share?id=1");
    at(2_000, "/notes");

    expect(
      filter.beforeSend(
        event(
          "$dead_click",
          { $current_url: `${ORIGIN}/notes` },
          new Date(1_500)
        )
      )
    ).toBeNull();
    expect(
      filter.beforeSend(
        event(
          "$dead_click",
          { $current_url: `${ORIGIN}/notes` },
          new Date(2_500)
        )
      )
    ).not.toBeNull();
  });

  it("drops a DOM-only replay batch recorded on /share and flushed after leaving", () => {
    const { filter, at } = createFilter();
    at(1_000, "/share?id=1");
    at(2_000, "/notes");

    expect(
      filter.beforeSend(
        event("$snapshot", {
          $snapshot_data: [
            { type: 2, timestamp: 1_100, data: "compressed-full-snapshot" },
            { type: 3, timestamp: 1_900, data: "compressed-mutation" }
          ]
        })
      )
    ).toBeNull();
  });

  it("keeps the replay records from outside the sensitive span", () => {
    const { filter, at } = createFilter();
    at(1_000, "/share?id=1");
    at(2_000, "/notes");

    const result = filter.beforeSend(
      event("$snapshot", {
        $snapshot_data: [
          { type: 3, timestamp: 900, data: "before" },
          { type: 3, timestamp: 1_500, data: "during" },
          { type: 3, timestamp: 2_100, data: "after" }
        ]
      })
    );
    expect(
      result?.properties.$snapshot_data.map((item: any) => item.data)
    ).toEqual(["before", "after"]);
  });

  it("drops a replay batch whose page metadata is a /share page", () => {
    const { filter } = createFilter();
    goTo("/notes");
    expect(
      filter.beforeSend(
        event("$snapshot", {
          $snapshot_data: [
            {
              type: 4,
              data: { href: `${ORIGIN}/share?id=1#token=${LINK_TOKEN}` }
            }
          ]
        })
      )
    ).toBeNull();
  });

  it("redacts replay metadata elsewhere and leaves compressed DOM data intact", () => {
    const { filter } = createFilter();
    goTo("/notes");
    const compressedDom = `binary&code=${OAUTH_CODE}`;
    const result = filter.beforeSend(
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

  it("drops log records on sensitive routes and redacts them elsewhere", () => {
    const { filter, at } = createFilter();
    at(1_000, "/oauth/google");
    expect(filter.beforeSendLog({ body: "callback" })).toBeNull();

    at(2_000, "/notes");
    const record = filter.beforeSendLog({
      body: `retry ${ORIGIN}/oauth/google?code=${OAUTH_CODE}`,
      attributes: { authToken: SESSION_TOKEN, attempt: 2 }
    });
    expectNoSecret(record);
    expect(record?.attributes).toMatchObject({ attempt: 2 });
  });
});

describe("resolveRedactedErrorPayload", () => {
  it.each([
    [{ message: `load ${ORIGIN}/share?id=1#token=${LINK_TOKEN}` }],
    [{ message: { url: `${ORIGIN}/oauth/x?code=${OAUTH_CODE}` } }],
    [
      { message: { at: "Network error", params: { authToken: SESSION_TOKEN } } }
    ],
    [{ message: `request failed: Authorization: Bearer ${SESSION_TOKEN}` }],
    [{ message: `callback ${ORIGIN}/oauth/x?%63ode=${OAUTH_CODE}` }],
    [
      { error: new Error(`refresh failed access_token=x&state=${OAUTH_STATE}`) }
    ],
    [{ error: { access_token: ACCESS_TOKEN } }],
    [
      {
        error: {
          legacyToken: SESSION_TOKEN,
          nested: { sessionToken: SESSION_TOKEN }
        }
      }
    ]
  ])("removes every credential (%#)", (detail) => {
    const payload = resolveRedactedErrorPayload(detail);
    expectNoSecret(
      payload instanceof Error ? `${payload.message} ${payload.stack}` : payload
    );
  });

  it("keeps the diagnostic context of an error", () => {
    const payload = resolveRedactedErrorPayload({
      message: { at: "Network error", params: { authToken: SESSION_TOKEN } }
    });
    expect(payload).toContain("Network error");
    expect(payload).toContain("authToken");
  });
});

describe("sanitizePersistedProperties", () => {
  it("redacts credential URLs stored in SDK persistence before /flags", () => {
    const register = vi.fn();
    sanitizePersistedProperties({
      persistence: {
        props: {
          distinct_id: "test-distinct-id",
          $initial_person_info: {
            r: `${ORIGIN}/oauth/google?code=${OAUTH_CODE}`,
            u: `${ORIGIN}/share?id=1#token=${LINK_TOKEN}`
          },
          $stored_person_properties: { authToken: SESSION_TOKEN }
        },
        register
      }
    } as any);

    expect(register).toHaveBeenCalledTimes(1);
    const updates = register.mock.calls[0][0];
    expectNoSecret(updates);
    expect(updates.$initial_person_info.u).toBe(`${ORIGIN}/share?id=1`);
    expect(updates).not.toHaveProperty("distinct_id");
  });

  it("writes nothing when the stored values are already clean", () => {
    const register = vi.fn();
    sanitizePersistedProperties({
      persistence: {
        props: { $initial_person_info: { r: "$direct", u: `${ORIGIN}/notes` } },
        register
      }
    } as any);
    expect(register).not.toHaveBeenCalled();
  });
});

describe("installPosthogTelemetry", () => {
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    posthogMock.state.optedOut = false;
    posthogMock.persistence = undefined;
    vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", PROJECT_KEY);
    goTo("/");
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.unstubAllEnvs();
  });

  function install(enabled: boolean, path = "/notes") {
    goTo(path);
    const consent = writable(enabled);
    const pathname = writable(new URL(path, ORIGIN).pathname);
    dispose = installPosthogTelemetry(consent, pathname);
    return {
      consent,
      navigate(next: string) {
        goTo(next);
        pathname.set(new URL(next, ORIGIN).pathname);
      }
    };
  }

  function emitErrorLog(detail: unknown) {
    window.dispatchEvent(new CustomEvent("errorLog", { detail }));
  }

  it("does not initialise PostHog or capture errors while analytics is off", () => {
    install(false);
    emitErrorLog({ message: "boom" });

    expect(posthogMock.init).not.toHaveBeenCalled();
    expect(posthogMock.captureException).not.toHaveBeenCalled();
    dispose?.();
    dispose = undefined;
    expect(posthogMock.opt_out_capturing).not.toHaveBeenCalled();
  });

  it("initialises with the credential filters and masking once analytics turns on", () => {
    const { consent } = install(false);
    consent.set(true);

    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    const config = posthogMock.init.mock.calls[0][1];
    expect(config).toMatchObject({
      disable_capture_url_hashes: true,
      mask_personal_data_properties: true,
      enable_recording_console_log: false,
      logs: { captureConsoleLogs: false }
    });
    expect(config.custom_personal_data_properties).toEqual(
      expect.arrayContaining(["token", "code", "state", "access_token"])
    );
    expect(typeof config.logs.beforeSend).toBe("function");
  });

  it("cleans persisted SDK properties when loaded and before each capture", () => {
    install(true);
    const config = posthogMock.init.mock.calls[0][1];
    const register = vi.fn();
    posthogMock.persistence = {
      props: {
        $initial_person_info: {
          r: "$direct",
          u: `${ORIGIN}/oauth/x?code=${OAUTH_CODE}`
        }
      },
      register
    };
    config.loaded();
    const sent = config.before_send(
      event("$pageview", { $current_url: `${ORIGIN}/notes?code=${OAUTH_CODE}` })
    );

    expect(register).toHaveBeenCalledTimes(2);
    expectNoSecret(register.mock.calls);
    expectNoSecret(sent);
  });

  it.each([
    `/share?id=1#token=${LINK_TOKEN}`,
    `/oauth/google?code=${OAUTH_CODE}`
  ])(
    "does not initialise PostHog on %s, and starts once the app leaves it",
    (path) => {
      const { navigate } = install(true, path);
      emitErrorLog({ message: "boom" });
      expect(posthogMock.init).not.toHaveBeenCalled();

      navigate("/notes");
      expect(posthogMock.init).toHaveBeenCalledTimes(1);
      expect(posthogMock.captureException).not.toHaveBeenCalled();
    }
  );

  it("stops capture on /share and /oauth after start and resumes on leaving", () => {
    const { navigate } = install(true);
    navigate(`/share?id=1#token=${LINK_TOKEN}`);
    expect(posthogMock.opt_out_capturing).toHaveBeenCalledTimes(1);
    emitErrorLog({ message: "boom" });
    expect(posthogMock.captureException).not.toHaveBeenCalled();

    navigate("/notes");
    expect(posthogMock.opt_in_capturing).toHaveBeenCalledWith({
      captureEventName: false
    });
    navigate(`/oauth/google?code=${OAUTH_CODE}`);
    expect(posthogMock.opt_out_capturing).toHaveBeenCalledTimes(2);
  });

  it("opts out when analytics turns off and stops capturing errors", () => {
    const { consent } = install(true);
    consent.set(false);
    emitErrorLog({ message: "boom" });

    expect(posthogMock.opt_out_capturing).toHaveBeenCalledTimes(1);
    expect(posthogMock.captureException).not.toHaveBeenCalled();
  });

  it("opts back in without an opt-in event when analytics turns on again", () => {
    const { consent } = install(true);
    consent.set(false);
    consent.set(true);

    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    expect(posthogMock.opt_in_capturing).toHaveBeenCalledWith({
      captureEventName: false
    });
  });

  it("leaves capture stopped after dispose without resetting the SDK", () => {
    install(true);
    dispose?.();
    dispose = undefined;

    expect(posthogMock.has_opted_out_capturing()).toBe(true);
    expect(posthogMock.reset).not.toHaveBeenCalled();
  });

  it("captures errors as redacted payloads", () => {
    install(true);
    emitErrorLog({
      message: { at: "Network error", params: { authToken: SESSION_TOKEN } }
    });

    expect(posthogMock.captureException).toHaveBeenCalledTimes(1);
    expectNoSecret(posthogMock.captureException.mock.calls[0][0]);
  });

  it("does nothing without a project key", () => {
    vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", "");
    install(true);
    expect(posthogMock.init).not.toHaveBeenCalled();
  });
});
