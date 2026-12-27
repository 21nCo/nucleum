import { randomUUID } from "node:crypto";
import { AuthFnPlacementDirectoryUnavailableError, type AuthFnSession } from "authfn";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerCoreRoutes } from "../app.js";
import { registerAccountCors } from "../http/cors.js";
import { createAccountTestHarness, type AccountTestHarness } from "../testing/harness.js";
import {
  ACCOUNT_TEST_ORIGIN,
  expectPostOk,
  postJson,
  signUpAccount
} from "../testing/interface-requests.js";
import {
  DIAGNOSTICS_PATH,
  MAX_DIAGNOSTICS_BYTES,
  MAX_DIAGNOSTICS_NOTE_LENGTH,
  MAX_DIAGNOSTICS_PER_HOUR,
  type DiagnosticReport,
  type DiagnosticReportStore
} from "./diagnostics-routes.js";

const authority = ACCOUNT_TEST_ORIGIN;
const now = new Date("2026-01-02T03:04:05.000Z");
const ipHeader = "x-test-client-ip";
const valid = {
  report: "Diagnostic information\nfake-report-text",
  product: "nucleum",
  environment: "test",
  appVersion: "0.0.0-test"
};

type Headers = Record<string, string>;

/** Builds a throwaway sign-up credential at runtime that meets the password policy. */
function generateCredential(): string {
  return [randomUUID().toUpperCase(), randomUUID(), "!"].join("");
}

/** Silences every console method and returns the spies that record its calls. */
function spyOnConsole() {
  return (["debug", "error", "info", "log", "warn"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => undefined)
  );
}

describe("POST /support/diagnostics", () => {
  let harness: AccountTestHarness;
  let app: Hono;
  let save: ReturnType<typeof vi.fn<DiagnosticReportStore["save"]>>;

  function mount(
    diagnosticReports?: DiagnosticReportStore,
    stores = harness.services.infra.stores
  ): Hono {
    const mounted = new Hono();
    registerCoreRoutes(mounted, {
      ...harness.services,
      infra: { ...harness.services.infra, stores, diagnosticReports }
    });
    return mounted;
  }

  async function send(
    body: unknown,
    headers: Headers = {},
    target = app
  ): Promise<Response> {
    const isStream = body instanceof ReadableStream;
    const rawBody =
      typeof body === "string" || body instanceof Blob || isStream
        ? body
        : JSON.stringify(body);
    return await target.request(
      new Request(new URL(DIAGNOSTICS_PATH, authority), {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: rawBody,
        ...(isStream ? { duplex: "half" } : {})
      } as RequestInit)
    );
  }

  async function withAccountId(
    headers: Headers
  ): Promise<{ accountId: string; headers: Headers }> {
    const session = await harness.services.auth.provider.authenticate(
      new Request(authority, { headers })
    );
    expect(session?.actorId).toBeTruthy();
    return { accountId: session!.actorId, headers };
  }

  async function signUpBearer(email: string): Promise<{ accountId: string; headers: Headers }> {
    const response = await postJson(
      (request) => app.fetch(request),
      "/auth/sign-up/password",
      { origin: authority },
      { email, password: generateCredential(), sessionMode: "bearer" }
    );
    await expectPostOk(response);
    const body = (await response.json()) as { data: { token: string } };
    return await withAccountId({ authorization: `Bearer ${body.data.token}` });
  }

  async function signUp(email: string): Promise<{ accountId: string; headers: Headers }> {
    return await withAccountId(await signUpAccount((request) => app.fetch(request), email));
  }

  function saved(): DiagnosticReport {
    expect(save).toHaveBeenCalledTimes(1);
    return save.mock.calls[0][0];
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now });
    harness = createAccountTestHarness({
      authority,
      regionId: "test-region",
      resolveClientIp: (request) => request.headers.get(ipHeader) ?? undefined
    });
    save = vi.fn<DiagnosticReportStore["save"]>(async () => undefined);
    app = mount({ save });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await harness.reset();
  });

  it("saves a valid report once with its note exactly as sent", async () => {
    const note = "  <b>fake</b> **note**\n ";
    expect((await send({ ...valid, note })).status).toBe(201);
    expect(saved()).toEqual({
      ...valid,
      note,
      accountId: null,
      receivedAt: now,
      regionId: "test-region"
    });
  });

  it.each([
    ["missing", {}],
    ["empty", { note: "" }],
    ["blank", { note: " \n\t " }]
  ])("saves a report with a %s note without a note", async (_name, extra) => {
    expect((await send({ ...valid, ...extra })).status).toBe(201);
    expect(saved().note).toBeNull();
  });

  it("accepts the longest note at its largest size", async () => {
    const note = "\u0001".repeat(MAX_DIAGNOSTICS_NOTE_LENGTH);
    expect((await send({ ...valid, note })).status).toBe(201);
    expect(saved().note).toBe(note);
  });

  it.each([
    ["a note over the limit", { ...valid, note: "n".repeat(MAX_DIAGNOSTICS_NOTE_LENGTH + 1) }],
    ["a note that is not a string", { ...valid, note: 7 }],
    ["a null note", { ...valid, note: null }],
    ["an account ID", { ...valid, accountId: "fake-account" }],
    ["a received time", { ...valid, receivedAt: "2020-01-01T00:00:00.000Z" }],
    ["a missing report", { ...valid, report: undefined }],
    ["a blank report", { ...valid, report: " " }],
    ["a product that is not a string", { ...valid, product: {} }],
    ["a missing environment", { ...valid, environment: undefined }],
    ["an overlong app version", { ...valid, appVersion: "1".repeat(129) }],
    ["an array", [valid]],
    ["null", "null"],
    ["malformed JSON", "{fake"]
  ])("answers 400 to %s and saves nothing", async (_name, body) => {
    expect((await send(body)).status).toBe(400);
    expect(save).not.toHaveBeenCalled();
  });

  it("accepts a body at the size limit and answers 413 one byte over it", async () => {
    const overhead = JSON.stringify({ ...valid, report: "" }).length;
    const report = "r".repeat(MAX_DIAGNOSTICS_BYTES - overhead);
    expect((await send({ ...valid, report: `${report}r` })).status).toBe(413);
    expect(save).not.toHaveBeenCalled();
    expect((await send({ ...valid, report })).status).toBe(201);
  });

  it("links a signed-in report to the session's account", async () => {
    const { accountId, headers } = await signUp("diagnostics-owner@example.test");
    expect((await send(valid, headers)).status).toBe(201);
    expect(saved().accountId).toBe(accountId);
  });

  it.each([
    ["an unknown", "=fake-stale-value"],
    ["an empty", "="]
  ])("refuses %s session cookie, also beside a valid bearer session", async (_name, value) => {
    const { headers } = await signUp("diagnostics-stale@example.test");
    const bearer = await signUpBearer("diagnostics-bearer@example.test");
    const cookie = headers.cookie.replace(/=[^;]*/g, value);
    expect((await send(valid, { cookie })).status).toBe(403);
    expect((await send(valid, { cookie, ...bearer.headers })).status).toBe(403);
    expect(save).not.toHaveBeenCalled();
  });

  it("links a valid bearer session when no session cookie is sent", async () => {
    const bearer = await signUpBearer("diagnostics-bearer-only@example.test");
    const authenticate = vi.spyOn(harness.services.auth.provider, "authenticate");
    expect((await send(valid, bearer.headers)).status).toBe(201);
    expect(saved().accountId).toBe(bearer.accountId);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it("refuses a malformed session cookie header without an equals sign beside a valid bearer session", async () => {
    const bearer = await signUpBearer("diagnostics-bare-cookie@example.test");
    const { sessionCookieName } = await harness.services.auth.cookieNamesForRequest(
      new Request(authority)
    );
    expect((await send(valid, { cookie: sessionCookieName, ...bearer.headers })).status).toBe(403);
    expect(save).not.toHaveBeenCalled();
  });

  it("refuses an expired session cookie even with its CSRF token", async () => {
    const { headers } = await signUp("diagnostics-expired@example.test");
    vi.setSystemTime(now.getTime() + 400 * 24 * 3_600_000);
    expect((await send(valid, headers)).status).toBe(403);
    expect(save).not.toHaveBeenCalled();
  });

  it("saves a report without a link when only other cookies are present", async () => {
    expect((await send(valid, { cookie: "fake-other=1" })).status).toBe(201);
    expect(saved().accountId).toBeNull();
  });

  it.each(["api-key", "user"] as const)(
    "takes no link or limit key from an API key acting as %s",
    async (actorType) => {
      const { auth } = harness.services;
      const session = {
        type: "api-key",
        id: "fake-key",
        actorId: "fake-actor",
        actorType,
        subject: { actorId: "fake-actor", actorType },
        methods: ["api-key"],
        scopes: ["*"],
        credential: { type: "api-key", id: "fake-key" }
      } as AuthFnSession;
      vi.spyOn(auth, "authorizeMutation").mockResolvedValue(session);
      vi.spyOn(auth.provider, "authenticate").mockResolvedValue(session);
      for (let sent = 0; sent < MAX_DIAGNOSTICS_PER_HOUR; sent += 1) {
        expect((await send(valid, { [ipHeader]: "192.0.2.20" })).status).toBe(201);
      }
      expect(save.mock.calls.every(([report]) => report.accountId === null)).toBe(true);
      expect((await send(valid, { [ipHeader]: "192.0.2.20" })).status).toBe(429);
      expect((await send(valid, { [ipHeader]: "192.0.2.21" })).status).toBe(201);
    }
  );

  it.each([
    ["no", {}],
    ["a wrong", { "x-authfn-csrf": "fake-csrf" }]
  ])("refuses a cross-site request with a session cookie and %s CSRF token", async (_name, csrf) => {
    const { headers } = await signUp("diagnostics-forged@example.test");
    const response = await send(valid, {
      cookie: headers.cookie,
      origin: "https://forged.example.test",
      ...csrf
    });
    expect(response.status).toBe(403);
    expect(save).not.toHaveBeenCalled();
  });

  it("limits reports per client IP for any hour", async () => {
    const first = { [ipHeader]: "192.0.2.10" };
    for (let sent = 0; sent < MAX_DIAGNOSTICS_PER_HOUR; sent += 1) {
      expect((await send(valid, first)).status).toBe(201);
    }
    const limited = await send(valid, first);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("3600");
    expect(save).toHaveBeenCalledTimes(MAX_DIAGNOSTICS_PER_HOUR);

    expect((await send(valid, { [ipHeader]: "192.0.2.11" })).status).toBe(201);
    vi.setSystemTime(now.getTime() + 3_600_000);
    expect((await send(valid, first)).status).toBe(201);
  });

  it("keeps counting newer reports when the oldest one ages out", async () => {
    const minute = 60_000;
    for (let sent = 0; sent < MAX_DIAGNOSTICS_PER_HOUR; sent += 1) {
      vi.setSystemTime(now.getTime() + sent * 10 * minute);
      expect((await send(valid)).status).toBe(201);
    }
    vi.setSystemTime(now.getTime() + 60 * minute + 1_000);
    expect((await send(valid)).status).toBe(201);
    expect((await send(valid)).status).toBe(429);
    expect(save).toHaveBeenCalledTimes(MAX_DIAGNOSTICS_PER_HOUR + 1);
  });

  it("limits a signed-in account across client IPs, apart from other accounts", async () => {
    const owner = await signUp("diagnostics-busy@example.test");
    const other = await signUp("diagnostics-quiet@example.test");
    for (let sent = 0; sent < MAX_DIAGNOSTICS_PER_HOUR; sent += 1) {
      const headers = { ...owner.headers, [ipHeader]: `192.0.2.${sent + 1}` };
      expect((await send(valid, headers)).status).toBe(201);
    }
    expect((await send(valid, { ...owner.headers, [ipHeader]: "192.0.2.99" })).status).toBe(429);
    expect((await send(valid, other.headers)).status).toBe(201);
  });

  it("keeps the report, note, cookie and token out of every log", async () => {
    const { headers } = await signUp("diagnostics-logs@example.test");
    const consoleCalls = spyOnConsole();
    const body = { ...valid, note: "fake-note-text" };
    const authorization = "Bearer fake-bearer-token";
    const accepted = await send(body, { ...headers, "x-request-id": "fake-session-token" });
    expect(accepted.status).toBe(201);
    const { requestId } = (await accepted.json()) as { requestId: string };
    expect((await send(body, { cookie: headers.cookie })).status).toBe(403);
    expect((await send(body, { authorization })).status).toBe(201);
    expect((await send('{"report":"fake-report-text')).status).toBe(400);
    save.mockRejectedValueOnce(new Error(`insert failed: ${JSON.stringify(body)}`));
    const failed = await send(body);
    expect(failed.status).toBe(500);

    const events = harness.logEvents();
    const output = JSON.stringify([events, consoleCalls.map((spy) => spy.mock.calls)]);
    const cookieValues = headers.cookie.split("; ").map((pair) => pair.slice(pair.indexOf("=") + 1));
    for (const secret of [
      "fake-report-text",
      "fake-note-text",
      "fake-bearer-token",
      "fake-session-token",
      headers["x-authfn-csrf"],
      ...cookieValues
    ]) {
      expect(secret).toBeTruthy();
      expect(output).not.toContain(secret);
    }
    expect(await failed.text()).not.toContain("fake-");
    for (const outcome of ["saved", "forbidden", "invalid", "store_failed"]) {
      expect(output).toContain(`"outcome":"${outcome}"`);
    }
    expect(output).toContain(`"bytes":${JSON.stringify(body).length},"requestId":"${requestId}"`);
  });

  it("logs and answers with its own request ID instead of the caller's", async () => {
    const callerId = "fake-session-token";
    const headers = { "x-request-id": callerId };
    const authorize = vi.spyOn(harness.services.auth, "authorizeMutation");
    const before = harness.logEvents().length;
    const responses = [
      await send(valid, headers),
      await send("{fake", headers),
      await send(valid, headers, mount())
    ];
    authorize.mockRejectedValueOnce(new AuthFnPlacementDirectoryUnavailableError());
    responses.push(await send(valid, headers));
    expect(responses.map(({ status }) => status)).toEqual([201, 400, 503, 503]);

    const answered: string[] = [];
    for (const response of responses) {
      const { requestId } = (await response.json()) as { requestId: string };
      expect(requestId).toMatch(/^req_[0-9a-f]+$/);
      expect(response.headers.get("x-request-id")).toBe(requestId);
      answered.push(requestId);
    }
    const events = harness.logEvents().slice(before) as { ctx: { requestId: string } }[];
    expect(events.map(({ ctx }) => ctx.requestId)).toEqual(answered);
    expect(JSON.stringify(events)).not.toContain(callerId);
  });

  it("logs and forwards only the outcome, size and request ID", async () => {
    const { headers } = await signUp("diagnostics-fields@example.test");
    const forward = vi.fn(async () => new Response());
    vi.stubGlobal("fetch", forward);
    vi.stubEnv("DEBUG_SINK_URL", "https://debug-sink.example.test");
    const consoleCalls = spyOnConsole();
    const before = harness.logEvents().length;
    const authorize = vi.spyOn(harness.services.auth, "authorizeMutation");
    expect((await send(valid, headers)).status).toBe(201);
    expect((await send("{fake")).status).toBe(400);
    expect((await send(valid, { cookie: headers.cookie })).status).toBe(403);
    expect((await send(valid, {}, mount())).status).toBe(503);
    authorize.mockRejectedValueOnce(new AuthFnPlacementDirectoryUnavailableError());
    expect((await send(valid)).status).toBe(503);
    authorize.mockRejectedValueOnce(new Error("fake-report-text"));
    expect((await send(valid)).status).toBe(500);

    const contexts = (harness.logEvents().slice(before) as { ctx: object }[]).map(({ ctx }) => ctx);
    const requestId = expect.any(String);
    const bytes = JSON.stringify(valid).length;
    expect(contexts).toEqual([
      { outcome: "saved", bytes, requestId },
      { outcome: "invalid", bytes: 5, requestId },
      { outcome: "forbidden", bytes, requestId },
      { outcome: "unavailable", requestId },
      { outcome: "auth_failed", bytes, requestId },
      { outcome: "failed", bytes, requestId }
    ]);
    expect(forward).not.toHaveBeenCalled();
    expect(consoleCalls.flatMap((spy) => spy.mock.calls)).toEqual([]);
  });

  it.each([
    ["report", 0xff],
    ["note", 0xc3]
  ])("answers 400 to malformed UTF-8 in the %s and saves nothing", async (field, byte) => {
    const [head, tail] = JSON.stringify({ ...valid, [field]: "fake|text" }).split("|");
    const body = new Blob([head, new Uint8Array([byte]), tail]);
    expect((await send(body)).status).toBe(400);
    expect(save).not.toHaveBeenCalled();
  });

  it("saves multi-byte text and a real replacement character as sent", async () => {
    const note = "\u00e9 \u6f22\u5b57 \ud83d\ude42 \uFFFD";
    expect((await send({ ...valid, note })).status).toBe(201);
    expect(saved().note).toBe(note);
  });

  it("answers 413 rather than 400 when a streamed body without Content-Length is both oversized and malformed UTF-8", async () => {
    const first = new TextEncoder().encode("{\"report\":\"");
    const invalidTail = new Uint8Array(MAX_DIAGNOSTICS_BYTES);
    invalidTail.fill(0x61);
    invalidTail[0] = 0xff;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(first);
        controller.enqueue(invalidTail);
        controller.close();
      }
    });
    expect((await send(stream)).status).toBe(413);
    expect(save).not.toHaveBeenCalled();
  });

  describe("a report begun signed in", () => {
    const header = "x-nucleum-signed-in";
    const signedIn = { [header]: "1" };

    async function expectRefused(headers: Headers): Promise<void> {
      const before = harness.logEvents().length;
      const response = await send(valid, { ...headers, ...signedIn });
      expect(response.status).toBe(403);
      expect(save).not.toHaveBeenCalled();
      const events = harness.logEvents().slice(before) as { ctx: object }[];
      expect(events.map(({ ctx }) => ctx)).toEqual([
        { outcome: "forbidden", bytes: JSON.stringify(valid).length, requestId: expect.any(String) }
      ]);
    }

    it("needs its bearer session at receipt", async () => {
      const { headers } = await signUpBearer("diagnostics-ended-bearer@example.test");
      vi.setSystemTime(now.getTime() + 400 * 24 * 3_600_000);
      await expectRefused(headers);
      expect((await send(valid, headers)).status).toBe(201);
      expect(saved().accountId).toBeNull();
    });

    it("needs its cookie session at receipt, also once the browser dropped the cookie", async () => {
      const { headers } = await signUp("diagnostics-ended-cookie@example.test");
      const { cookie: _dropped, ...withoutCookie } = headers;
      vi.setSystemTime(now.getTime() + 400 * 24 * 3_600_000);
      await expectRefused(headers);
      await expectRefused(withoutCookie);
      expect((await send(valid, withoutCookie)).status).toBe(201);
      expect(saved().accountId).toBeNull();
    });

    it.each(["session", "api-key"] as const)(
      "is refused for a %s credential that is no full session",
      async (type) => {
        vi.spyOn(harness.services.auth, "authorizeMutation").mockResolvedValue({
          type,
          id: "fake-credential",
          actorId: "fake-actor",
          actorType: "user",
          subject: { actorId: "fake-actor", actorType: "user" },
          methods: [type],
          scopes: type === "session" ? ["nucleum:read"] : ["*"],
          credential: { type, id: "fake-credential" }
        } as unknown as AuthFnSession);
        await expectRefused({});
      }
    );

    it.each([
      ["cookie", signUp],
      ["bearer", signUpBearer]
    ])("is linked to the account of its valid %s session", async (name, start) => {
      const { accountId, headers } = await start(`diagnostics-marked-${name}@example.test`);
      expect((await send(valid, { ...headers, ...signedIn })).status).toBe(201);
      expect(saved().accountId).toBe(accountId);
    });

    it("may say so from an allowed origin", async () => {
      const crossOrigin = new Hono();
      registerAccountCors(crossOrigin, ["https://app.example.test"]);
      const response = await crossOrigin.request(new URL(DIAGNOSTICS_PATH, authority), {
        method: "OPTIONS",
        headers: {
          origin: "https://app.example.test",
          "access-control-request-method": "POST",
          "access-control-request-headers": header
        }
      });
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-headers")?.split(",")).toContain(header);
    });
  });

  it("answers 503 without a store", async () => {
    expect((await send(valid, {}, mount())).status).toBe(503);
  });

  it("answers 503 without an atomic store for the limit and saves nothing", async () => {
    const { kv } = harness.services.infra.stores;
    expect((await send(valid, {}, mount({ save }, { kv }))).status).toBe(503);
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps the account app operational and answers 503 when atomicKv lacks compareAndSet", async () => {
    const { kv, atomicKv } = harness.services.infra.stores;
    const { compareAndSet: _omitted, ...withoutCas } = atomicKv!;
    const mounted = mount({ save }, { kv, atomicKv: withoutCas });
    expect((await mounted.request(new URL("/health", authority))).status).toBe(200);
    expect((await send(valid, {}, mounted)).status).toBe(503);
    expect(save).not.toHaveBeenCalled();
  });
});
