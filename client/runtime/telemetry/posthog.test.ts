import type { CaptureResult } from "posthog-js";
import { writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const posthogMock = vi.hoisted(() => {
  const state = { optedOut: false };
  return {
    state,
    init: vi.fn(),
    reset: vi.fn(),
    set_config: vi.fn(),
    consent: {},
    config: {},
    __request_queue: [],
    _send_request: vi.fn(),
    get_distinct_id: vi.fn(),
    get_property: vi.fn(),
    captureException: vi.fn(),
    opt_in_capturing: vi.fn(() => {
      state.optedOut = false;
    }),
    opt_out_capturing: vi.fn(() => {
      state.optedOut = true;
    }),
    has_opted_out_capturing: vi.fn(() => state.optedOut),
    startSessionRecording: vi.fn(),
    stopSessionRecording: vi.fn(),
    persistence: undefined as
      | {
          props: Record<string, unknown>;
          register: ReturnType<typeof vi.fn>;
          unregister: ReturnType<typeof vi.fn>;
        }
      | undefined
  };
});
vi.mock("posthog-js", () => ({ default: posthogMock }));

import { sanitizePersistedProperties } from "@nucleum/client/runtime/telemetry/posthog";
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

/** A filter whose page visited /share from 1s to 2s and is now on /notes. */
function createFilterAfterShareVisit() {
  const created = createFilter();
  created.at(1_000, "/share?id=1");
  created.at(2_000, "/notes");
  return created;
}

describe("PostHog before_send credential filter", () => {
  beforeEach(() => goTo("/"));

  it.each([
    [
      "public-link token in the fragment",
      `/share?id=1#token=${LINK_TOKEN}`,
      "/share"
    ],
    [
      "session token query",
      `/notes?id=1&token=${LINK_TOKEN}`,
      "/notes?id=1&token=[redacted]"
    ],
    ["OAuth code", `/oauth/google?id=1&code=${OAUTH_CODE}`, "/oauth/google"],
    ["OAuth state", `/oauth/google?id=1&state=${OAUTH_STATE}`, "/oauth/google"],
    [
      "access token",
      `/notes?id=1&access_token=${ACCESS_TOKEN}`,
      "/notes?id=1&access_token=[redacted]"
    ],
    [
      "access token in the fragment",
      `/notes?id=1#access_token=${ACCESS_TOKEN}`,
      "/notes?id=1"
    ],
    [
      "percent-encoded code name",
      `/oauth/google?id=1&%63ode=${OAUTH_CODE}`,
      "/oauth/google"
    ],
    [
      "camelCase session token",
      `/notes?id=1&authToken=${SESSION_TOKEN}`,
      "/notes?id=1&authToken=[redacted]"
    ],
    [
      "public-link fragment encoded below a redirect's query",
      `/login?next=/share?id=1%23${LINK_TOKEN}`,
      "/login?next=/share"
    ],
    [
      "public-link fragments at two depths in a redirect",
      `/login?next=/share?id=1%2523${LINK_TOKEN}%23section`,
      "/login?next=/share"
    ]
  ])("strips the %s from every URL property", (_label, path, kept) => {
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
    expect(result?.properties.$current_url).toBe(`${ORIGIN}${kept}`);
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
    const { filter } = createFilterAfterShareVisit();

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
    const { filter } = createFilterAfterShareVisit();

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
    const { filter } = createFilterAfterShareVisit();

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
    const compressedDom = "\u001f\u008btest-compressed-dom";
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

  it.each([
    ["/%73hare?id=1", true],
    ["/o%61uth/google", true],
    ["/SHARE", true],
    ["/%E0%A4%A", true],
    ["/shared-notes", false],
    ["/oauthx", false],
    ["/notes/share", false],
    ["/%73hared", false]
  ])("classifies %s as sensitive: %s", (path, isSensitive) => {
    const { filter, at } = createFilter();
    at(1_000, path);
    expect(filter.isOnSensitiveRoute()).toBe(isSensitive);
    const result = filter.beforeSend(
      event("$autocapture", { $pathname: path })
    );
    expect(result === null).toBe(isSensitive);
  });

  it("drops heatmap pages and replay metadata of percent-encoded sensitive routes", () => {
    const { filter } = createFilter();
    goTo("/notes");
    expect(
      filter.beforeSend(
        event("$$heatmap", {
          $heatmap_data: {
            [`${ORIGIN}/%73hare?id=1#token=${LINK_TOKEN}`]: [{ x: 1 }]
          }
        })
      )
    ).toBeNull();
    expect(
      filter.beforeSend(
        event("$snapshot", {
          $snapshot_data: [
            { type: 4, data: { href: `${ORIGIN}/o%61uth/google?x=1` } }
          ]
        })
      )
    ).toBeNull();
  });

  it("remembers every sensitive span, however many route changes come before a flush", () => {
    const { filter, at } = createFilter();
    for (let visit = 0; visit < 100; visit += 1) {
      at(visit * 1_000, "/share?id=1");
      at(visit * 1_000 + 500, "/notes");
    }
    const result = filter.beforeSend(
      event("$snapshot", {
        $snapshot_data: [
          { type: 3, timestamp: 250, data: "first share visit" },
          { type: 3, timestamp: 750, data: "between visits" }
        ]
      })
    );
    expect(
      result?.properties.$snapshot_data.map((item: any) => item.data)
    ).toEqual(["between visits"]);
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
  function persistence(props: Record<string, unknown>) {
    return {
      props,
      register: vi.fn((update: Record<string, unknown>) =>
        Object.assign(props, update)
      ),
      unregister: vi.fn((key: string) => delete props[key])
    };
  }

  function nested(depth: number): unknown {
    return depth === 0 ? "leaf" : { child: nested(depth - 1) };
  }

  it("redacts credential URLs stored in SDK persistence before /flags", () => {
    const store = persistence({
      distinct_id: "test-distinct-id",
      $initial_person_info: {
        r: `${ORIGIN}/oauth/google?code=${OAUTH_CODE}`,
        u: `${ORIGIN}/share?id=1#token=${LINK_TOKEN}`,
        n: `${ORIGIN}/login?next=/share?id=1%23${LINK_TOKEN}`,
        m: `${ORIGIN}/login?next=/share?id=1%2523${LINK_TOKEN}%23section`
      },
      $stored_person_properties: { authToken: SESSION_TOKEN }
    });
    sanitizePersistedProperties({ persistence: store });

    expect(store.register).toHaveBeenCalledTimes(2);
    expectNoSecret(store.props);
    expect(store.props.$initial_person_info).toMatchObject({
      u: `${ORIGIN}/share`,
      n: `${ORIGIN}/login?next=/share`,
      m: `${ORIGIN}/login?next=/share`
    });
    expect(store.props.distinct_id).toBe("test-distinct-id");
  });

  it("writes nothing when the stored values are already clean", () => {
    const store = persistence({
      $initial_person_info: { r: "$direct", u: `${ORIGIN}/notes` }
    });
    sanitizePersistedProperties({ persistence: store });
    expect(store.register).not.toHaveBeenCalled();
    expect(store.unregister).not.toHaveBeenCalled();
  });

  it("removes a property it cannot sanitise and still redacts the others", () => {
    const store = persistence({
      $initial_person_info: { r: `${ORIGIN}/oauth/google?code=${OAUTH_CODE}` },
      $stored_person_properties: nested(80)
    });
    sanitizePersistedProperties({ persistence: store });

    expect(store.unregister).toHaveBeenCalledWith("$stored_person_properties");
    expect(store.props).not.toHaveProperty("$stored_person_properties");
    expectNoSecret(store.props);
    expect(store.props.$initial_person_info).toEqual({
      r: `${ORIGIN}/oauth/google`
    });
  });

  it("removes a credential URL whose redacted value cannot be saved", () => {
    const store = persistence({
      $initial_referrer_info: {
        referrer: `${ORIGIN}/share#token=${LINK_TOKEN}`
      }
    });
    store.register.mockImplementation(() => {
      throw new Error("storage full");
    });
    sanitizePersistedProperties({ persistence: store });

    expect(store.props).not.toHaveProperty("$initial_referrer_info");
  });
});

describe("installPosthogTelemetry", () => {
  let dispose: (() => void) | undefined;
  let installPosthogTelemetry: typeof import("@nucleum/client/runtime/telemetry/posthog").installPosthogTelemetry;

  beforeEach(async () => {
    vi.clearAllMocks();
    posthogMock.state.optedOut = false;
    posthogMock.consent = {};
    posthogMock._send_request = vi.fn();
    posthogMock.persistence = undefined;
    vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", PROJECT_KEY);
    goTo("/");
    vi.resetModules();
    ({ installPosthogTelemetry } =
      await import("@nucleum/client/runtime/telemetry/posthog"));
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

  function sdkConfig() {
    return posthogMock.init.mock.calls[0][1];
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
    const config = sdkConfig();
    expect(config).toMatchObject({
      disable_capture_url_hashes: true,
      mask_personal_data_properties: true,
      enable_recording_console_log: false,
      logs: { captureConsoleLogs: false }
    });
    expect(config.custom_personal_data_properties).toEqual(
      expect.arrayContaining(["token", "code", "state", "access_token"])
    );
  });

  it("sends no log record, since Logs add the page URL after beforeSend", () => {
    install(true);
    expect(sdkConfig().logs.beforeSend({ body: "ready" })).toBeNull();
  });

  it("cleans persisted SDK properties when loaded and before each capture", () => {
    install(true);
    const config = sdkConfig();
    const props: Record<string, unknown> = {
      $initial_person_info: {
        r: "$direct",
        u: `${ORIGIN}/oauth/x?code=${OAUTH_CODE}`
      }
    };
    posthogMock.persistence = {
      props,
      register: vi.fn((update) => Object.assign(props, update)),
      unregister: vi.fn()
    };
    config.loaded();
    expectNoSecret(props);
    props.$initial_person_info = { u: `${ORIGIN}/share#token=${LINK_TOKEN}` };
    const sent = config.before_send(
      event("$pageview", { $current_url: `${ORIGIN}/notes?code=${OAUTH_CODE}` })
    );

    expect(posthogMock.persistence.register).toHaveBeenCalledTimes(2);
    expectNoSecret(props);
    expectNoSecret(sent);
  });

  it.each([
    `/share?id=1#token=${LINK_TOKEN}`,
    `/oauth/google?code=${OAUTH_CODE}`,
    `/%73hare?id=1#token=${LINK_TOKEN}`,
    `/o%61uth/google?code=${OAUTH_CODE}`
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

  it("sends nothing and stops replay on /share and /oauth after start, and resumes on leaving", () => {
    const { navigate } = install(true);
    const config = sdkConfig();
    navigate(`/share?id=1#token=${LINK_TOKEN}`);

    expect(config.before_send(event("$pageview", {}))).toBeNull();
    expect(posthogMock.stopSessionRecording).toHaveBeenCalledTimes(1);
    emitErrorLog({ message: "boom" });
    expect(posthogMock.captureException).not.toHaveBeenCalled();

    navigate("/notes");
    expect(config.before_send(event("$pageview", {}))).not.toBeNull();
    expect(posthogMock.startSessionRecording).toHaveBeenCalledTimes(1);
    expect(posthogMock.startSessionRecording).toHaveBeenCalledWith();

    navigate(`/oauth/google?code=${OAUTH_CODE}`);
    expect(config.before_send(event("$pageview", {}))).toBeNull();
    expect(posthogMock.stopSessionRecording).toHaveBeenCalledTimes(2);
    expect(posthogMock.opt_out_capturing).not.toHaveBeenCalled();
  });

  it("opts out when analytics turns off and stops capturing errors", () => {
    const { consent } = install(true);
    consent.set(false);
    emitErrorLog({ message: "boom" });

    expect(posthogMock.opt_out_capturing).toHaveBeenCalledTimes(1);
    expect(posthogMock.stopSessionRecording).toHaveBeenCalledTimes(1);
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

  it("drops events when another tab opts the shared SDK state back in", () => {
    const { consent, navigate } = install(true);
    const config = sdkConfig();
    consent.set(false);
    posthogMock.state.optedOut = false;
    expect(config.before_send(event("$pageview", {}))).toBeNull();
    expect(posthogMock.captureException).not.toHaveBeenCalled();

    consent.set(true);
    navigate(`/share?id=1#token=${LINK_TOKEN}`);
    posthogMock.state.optedOut = false;
    expect(config.before_send(event("$pageview", {}))).toBeNull();

    navigate("/notes");
    dispose?.();
    dispose = undefined;
    posthogMock.state.optedOut = false;
    expect(config.before_send(event("$pageview", {}))).toBeNull();
  });

  it("stops sending after dispose without opting out other tabs or resetting the SDK", () => {
    install(true);
    const config = sdkConfig();
    dispose?.();
    dispose = undefined;
    emitErrorLog({ message: "boom" });

    expect(config.before_send(event("$pageview", {}))).toBeNull();
    expect(posthogMock.stopSessionRecording).toHaveBeenCalledTimes(1);
    expect(posthogMock.opt_out_capturing).not.toHaveBeenCalled();
    expect(posthogMock.reset).not.toHaveBeenCalled();
    expect(posthogMock.captureException).not.toHaveBeenCalled();
  });

  it("keeps one route filter across remounts, as the SDK keeps its first callbacks", () => {
    install(true);
    const config = sdkConfig();
    dispose?.();
    const second = install(true, `/share?id=1#token=${LINK_TOKEN}`);
    expect(config.before_send(event("$pageview", {}))).toBeNull();
    const onShare = Date.now();

    second.navigate("/notes");
    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    expect(config.before_send(event("$pageview", {}))).not.toBeNull();
    expect(
      config.before_send(
        event("$snapshot", {
          $snapshot_data: [{ type: 3, timestamp: onShare, data: "dom" }]
        })
      )
    ).toBeNull();
  });

  it("ignores a disposed installation's consent after a remount", () => {
    const first = install(true);
    const firstDispose = dispose!;
    const second = install(false);
    firstDispose();
    first.consent.set(true);

    expect(sdkConfig().before_send(event("$pageview", {}))).toBeNull();
    second.consent.set(true);
    expect(sdkConfig().before_send(event("$pageview", {}))).not.toBeNull();
  });

  it.each([
    { at: "Network error", params: { authToken: SESSION_TOKEN } },
    `Redirect failed: ${ORIGIN}/login?next=/share?id=1%23${LINK_TOKEN}`,
    `Redirect failed: ${ORIGIN}/login?next=/share?id=1%2523${LINK_TOKEN}%23section`
  ])("captures errors as redacted payloads (%#)", (message) => {
    install(true);
    emitErrorLog({ message });

    expect(posthogMock.captureException).toHaveBeenCalledTimes(1);
    expectNoSecret(posthogMock.captureException.mock.calls[0][0]);
  });

  it("does nothing without a project key", () => {
    vi.stubEnv("VITE_POSTHOG_PROJECT_KEY", "");
    install(true);
    expect(posthogMock.init).not.toHaveBeenCalled();
  });

  describe("account identity", () => {
    const account = {
      id: "00000000-0000-4000-8000-000000000001",
      properties: { region: "eu" }
    };
    const nextAccount = {
      id: "00000000-0000-4000-8000-000000000002",
      properties: { region: "us" }
    };
    const identify = vi.fn();
    const expectIdentifiedOnce = (identified: typeof account) => {
      expect(identify).toHaveBeenCalledTimes(1);
      expect(identify).toHaveBeenCalledWith(
        identified.id,
        identified.properties
      );
    };
    let setPosthogUserIdentity: typeof import("@nucleum/client/runtime/telemetry/posthog").setPosthogUserIdentity;

    beforeEach(async () => {
      Object.assign(posthogMock, { identify });
      ({ setPosthogUserIdentity } =
        await import("@nucleum/client/runtime/telemetry/posthog"));
    });

    it.each([
      ["analytics turns on", false, "/notes"],
      ["the app leaves /share", true, `/share?id=1#token=${LINK_TOKEN}`]
    ])(
      "identifies an account known before init exactly once, after PostHog starts when %s",
      (_label, enabled, path) => {
        setPosthogUserIdentity(account);
        const { consent, navigate } = install(enabled, path);
        expect(identify).not.toHaveBeenCalled();

        consent.set(true);
        navigate("/notes");
        consent.set(false);
        consent.set(true);
        setPosthogUserIdentity(account);

        expectIdentifiedOnce(account);
        expect(identify.mock.invocationCallOrder[0]).toBeGreaterThan(
          posthogMock.init.mock.invocationCallOrder[0]
        );
      }
    );

    it("applies an account change only while capture is allowed", () => {
      const { consent, navigate } = install(true);
      consent.set(false);
      setPosthogUserIdentity(account);
      navigate(`/oauth/google?code=${OAUTH_CODE}`);
      consent.set(true);
      expect(identify).not.toHaveBeenCalled();

      navigate("/notes");
      expectIdentifiedOnce(account);
    });

    it("never identifies an ended account context once the next account consents", () => {
      const { consent } = install(false);
      const releaseFirst = setPosthogUserIdentity(account);
      releaseFirst();
      consent.set(true);
      expect(posthogMock.init).toHaveBeenCalledTimes(1);
      expect(identify).not.toHaveBeenCalled();

      const releaseNext = setPosthogUserIdentity(nextAccount);
      releaseFirst();
      consent.set(false);
      consent.set(true);

      expectIdentifiedOnce(nextAccount);
      releaseNext();
    });

    it("resets the SDK identity when an identified account context ends", () => {
      install(true);
      const releaseFirst = setPosthogUserIdentity(account);
      expect(identify).toHaveBeenCalledTimes(1);

      releaseFirst();
      releaseFirst();
      expect(posthogMock.reset).toHaveBeenCalledTimes(1);
      expect(posthogMock.reset.mock.invocationCallOrder[0]).toBeGreaterThan(
        identify.mock.invocationCallOrder[0]
      );

      const releaseNext = setPosthogUserIdentity(nextAccount);
      setPosthogUserIdentity(nextAccount);
      expect(identify).toHaveBeenCalledTimes(2);
      expect(identify).toHaveBeenLastCalledWith(
        nextAccount.id,
        nextAccount.properties
      );
      releaseNext();
    });

    it("does not reset the SDK when the ended account was never identified", () => {
      const { consent } = install(true);
      consent.set(false);
      const release = setPosthogUserIdentity(account);
      release();

      expect(identify).not.toHaveBeenCalled();
      expect(posthogMock.reset).not.toHaveBeenCalled();
    });
  });
});
