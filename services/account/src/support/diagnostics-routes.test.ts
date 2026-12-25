import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerCoreRoutes } from "../app.js";
import { cookiePairs, csrfFromCookies } from "../testing/cookies.js";
import { createAccountTestHarness, type AccountTestHarness } from "../testing/harness.js";
import {
  DIAGNOSTICS_PATH,
  MAX_DIAGNOSTICS_BYTES,
  MAX_DIAGNOSTICS_NOTE_LENGTH,
  MAX_DIAGNOSTICS_PER_HOUR,
  type DiagnosticReport,
  type DiagnosticReportStore
} from "./diagnostics-routes.js";

const authority = "http://support.account.test";
const now = new Date("2026-01-02T03:04:05.000Z");
const ipHeader = "x-test-client-ip";
const valid = {
  report: "Diagnostic information\nfake-report-text",
  product: "nucleum",
  environment: "test",
  appVersion: "0.0.0-test"
};

type Headers = Record<string, string>;

describe("POST /support/diagnostics", () => {
  let harness: AccountTestHarness;
  let app: Hono;
  let save: ReturnType<typeof vi.fn<DiagnosticReportStore["save"]>>;

  function mount(diagnosticReports?: DiagnosticReportStore): Hono {
    const mounted = new Hono();
    registerCoreRoutes(mounted, {
      ...harness.services,
      infra: { ...harness.services.infra, diagnosticReports }
    });
    return mounted;
  }

  async function send(body: unknown, headers: Headers = {}, target = app): Promise<Response> {
    return await target.request(new URL(DIAGNOSTICS_PATH, authority), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body)
    });
  }

  async function signUp(email: string): Promise<{ accountId: string; headers: Headers }> {
    const response = await app.request(new URL("/auth/sign-up/password", authority), {
      method: "POST",
      headers: { "content-type": "application/json", origin: authority },
      body: JSON.stringify({ email, password: `Fake-${randomUUID()}!`, sessionMode: "cookie" })
    });
    expect(response.status).toBe(200);
    const cookies = cookiePairs(response);
    const headers = {
      cookie: cookies.join("; "),
      "x-authfn-csrf": csrfFromCookies(cookies, "nucleus")?.value ?? ""
    };
    const session = await harness.services.auth.provider.authenticate(
      new Request(authority, { headers })
    );
    expect(session?.actorId).toBeTruthy();
    return { accountId: session!.actorId, headers };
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

  it("saves a report with an unusable session cookie without a link", async () => {
    const { headers } = await signUp("diagnostics-stale@example.test");
    const cookie = headers.cookie.replace(/=[^;]+/g, "=fake-stale-value");
    expect((await send(valid, { cookie })).status).toBe(201);
    expect(saved().accountId).toBeNull();
  });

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
    const consoleCalls = (["debug", "error", "info", "log", "warn"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined)
    );
    const body = { ...valid, note: "fake-note-text" };
    const authorization = "Bearer fake-bearer-token";
    const requestId = "fake-request-id";
    expect((await send(body, { ...headers, "x-request-id": requestId })).status).toBe(201);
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

  it("answers 503 without a store", async () => {
    expect((await send(valid, {}, mount())).status).toBe(503);
  });
});
