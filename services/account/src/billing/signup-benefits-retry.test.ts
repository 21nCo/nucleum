import { createHash } from "node:crypto";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { Logger } from "@logfn/core";
import { buildAccountServices, registerCoreRoutes, type AccountServices } from "../app.js";
import { resolveAccountAuthNamespace } from "../auth/constants.js";
import { createAccountTestHarness, type AccountTestHarness } from "../testing/harness.js";
import { ACCOUNT_TEST_ORIGIN, postJson, signUpAccount } from "../testing/interface-requests.js";
import { DISCOUNT_TIER_MODEL } from "./eligibility/discount-tiers.schema.js";

const email = "retry-account@example.test";
const password = "test-password-long-enough";
const verifier = "test-verifier-".repeat(4);
const failure = Object.assign(new Error(`test failure for ${email}`), { code: "TEST_FAILURE" });

type Step = "lookup" | "discount" | "trial";

interface Session {
  actorId: string;
  metadata: { nucleus: Record<string, unknown> };
}

interface UserRow {
  id: string;
  primaryEmail: string;
  metadata: Record<string, unknown>;
}

describe("signup benefits retry", () => {
  let harness: AccountTestHarness;
  let services: AccountServices;
  let app: Hono;
  let logError: MockInstance<Logger["error"]>;

  /** Starts the account service over the harness database, with billing switched on or off. */
  function start(billing: "on" | "off") {
    const { infra, deployment, integrations } = harness.services;
    const env = { BILLFN_ENABLED: String(billing === "on") };
    services = buildAccountServices({ infra: { ...infra, billing: { env: () => env } }, deployment, integrations });
    app = new Hono();
    registerCoreRoutes(app, services);
  }

  async function restart(billing: "on" | "off") {
    await services.close();
    start(billing);
  }

  beforeEach(() => {
    harness = createAccountTestHarness({ authority: ACCOUNT_TEST_ORIGIN, enableRateLimit: false });
    logError = vi.spyOn(harness.services.infra.logger, "error");
    start("on");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await services.close();
    await harness.reset();
  });

  async function post(path: string, body: Record<string, unknown>, token?: string) {
    const headers: HeadersInit = token ? { authorization: `Bearer ${token}` } : {};
    const response = await postJson((request) => app.request(request), path, headers, body);
    const text = await response.text();
    expect(response.status, text).toBe(200);
    return (JSON.parse(text) as { data: { token: string; session: Session } }).data;
  }

  const signUp = (profile?: Record<string, unknown>) =>
    post("/auth/sign-up/password", { email, password, sessionMode: "bearer", profile });
  const signIn = () => post("/auth/sign-in/password", { email, password, sessionMode: "bearer" });

  const users = { model: "users", where: [], namespace: resolveAccountAuthNamespace() };
  const user = async () => (await harness.database.findMany<UserRow>(users))[0]!;
  const marks = () => harness.database.findMany({ ...users, model: "widget_tokens" });

  /** Expects the account to wait for its benefits: its mark is stored beside it, as a token that is revoked. */
  async function expectWaiting() {
    const { id } = await user();
    expect(await marks()).toMatchObject([{ userId: id, scopes: [], revokedAt: expect.any(Date) }]);
  }

  const tiers = async () =>
    (await harness.database.findMany<{ tier: number }>({ model: DISCOUNT_TIER_MODEL, where: [] })).map(({ tier }) => tier);
  const trials = () =>
    harness.database.findMany<{ startsAt: string; expiresAt: string; kind: string }>({
      model: "entitlementGrants", where: [], namespace: "billfn"
    });

  async function failNext(step: Step) {
    const billing = (await services.getBillFn())!;
    if (step === "lookup") vi.spyOn(billing, "getEntitlements").mockRejectedValueOnce(failure);
    else if (step === "discount") vi.spyOn(harness.database, "upsert").mockRejectedValueOnce(failure);
    else vi.spyOn(billing.services.grants, "create").mockRejectedValueOnce(failure);
  }

  /** Signs up an account whose trial could not be written, so that it waits for the next sign-in. */
  async function signUpWaiting() {
    await failNext("trial");
    const session = await signUp();
    await expectWaiting();
    expect(await trials()).toEqual([]);
    return session;
  }

  async function expectComplete(tier = 35) {
    expect(await tiers()).toEqual([tier]);
    expect(await trials()).toMatchObject([{ kind: "trial" }]);
    expect(await marks()).toEqual([]);
  }

  it.each<{ step: Step; tiersAfterSignup: number[] }>([
    { step: "lookup", tiersAfterSignup: [] },
    { step: "discount", tiersAfterSignup: [] },
    { step: "trial", tiersAfterSignup: [35] }
  ])("adds what a failed $step left out at the next sign-in, and nothing after that", async ({ step, tiersAfterSignup }) => {
    await failNext(step);
    await signUp();
    expect(await tiers()).toEqual(tiersAfterSignup);
    expect(await trials()).toEqual([]);
    await expectWaiting();

    await signIn();
    await expectComplete();
    const [{ expiresAt }] = await trials();
    expect(Math.abs(Date.parse(expiresAt) - Date.now() - 14 * 24 * 60 * 60 * 1000)).toBeLessThan(60_000);

    const lookup = vi.spyOn((await services.getBillFn())!, "getEntitlements");
    lookup.mockClear();
    const before = [await user(), await trials()];
    await signIn();
    expect(lookup).not.toHaveBeenCalled();
    expect([await user(), await trials()]).toEqual(before);
    expect(logError.mock.calls).toEqual([
      ["nucleus account signup benefit failed", { step, code: "TEST_FAILURE" }]
    ]);
  });

  it("allows a sign-in whose retry fails too, and tries again at the one after it", async () => {
    await signUpWaiting();
    await failNext("trial");
    await signIn();
    expect(await trials()).toEqual([]);
    await expectWaiting();
    expect(logError).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(logError.mock.calls)).not.toContain(email);

    await signIn();
    await expectComplete();
  });

  it("allows and logs a sign-in that cannot read the mark, and tries again at the one after it", async () => {
    await signUpWaiting();
    logError.mockClear();
    const findOne = harness.database.findOne.bind(harness.database);
    const read = vi.spyOn(harness.database, "findOne").mockImplementation((params) =>
      params.model === "widget_tokens" ? Promise.reject(failure) : findOne(params));
    await signIn();
    read.mockRestore();
    expect(logError.mock.calls).toEqual([
      ["nucleus account signup benefit failed", { step: "mark", code: "TEST_FAILURE" }]
    ]);
    expect(await trials()).toEqual([]);
    await expectWaiting();

    await signIn();
    await expectComplete();
  });

  it("leaves no mark after a complete signup", async () => {
    await signUp();
    await expectComplete();
    expect(logError).not.toHaveBeenCalled();
  });

  it("gives an account without the mark nothing at a sign-in or at bootstrap", async () => {
    await restart("off");
    await signUp();
    await restart("on");
    expect(await services.getBillFn()).not.toBeNull();

    const { token } = await signIn();
    await post("/auth/nucleus/bootstrap", {}, token);
    expect([await tiers(), await trials()]).toEqual([[], []]);
  });

  it("keeps the 50% discount an account already has", async () => {
    await signUpWaiting();
    await harness.database.updateMany({ model: DISCOUNT_TIER_MODEL, where: [], data: { tier: 50 } });
    await signIn();
    await expectComplete(50);
  });

  it("leaves one trial and one discount after two sign-ins at the same moment", async () => {
    await signUpWaiting();
    const billing = (await services.getBillFn())!;
    const create = vi.spyOn(billing.services.grants, "create");
    create.mockClear();
    const getEntitlements = billing.getEntitlements.bind(billing);
    let release = () => {};
    const bothLookedUp = new Promise<void>((resolve) => {
      release = resolve;
    });
    let lookups = 0;
    vi.spyOn(billing, "getEntitlements").mockImplementation(async (subject) => {
      const entitlements = await getEntitlements(subject);
      lookups += 1;
      if (lookups === 2) release();
      await bothLookedUp;
      return entitlements;
    });
    await Promise.all([signIn(), signIn()]);
    expect(create).toHaveBeenCalledTimes(2);
    await expectComplete();
    expect(logError).toHaveBeenCalledTimes(1);
  });

  it("adds the missing discount to an account that got its trial from elsewhere", async () => {
    await failNext("discount");
    await signUp();
    const { id } = await user();
    const billing = (await services.getBillFn())!;
    const subject = { principalId: id };
    const entitlements = await billing.getEntitlements(subject);
    if (!entitlements.ok) throw new Error("The test account has no billing account");
    await billing.services.grants.create({
      billingAccountId: entitlements.data.billingAccount.id,
      subject,
      planKey: "nucleus",
      kind: "trial",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      operator: { id: "test-operator", type: "service" },
      reason: "test trial from an operator"
    });
    const before = await trials();
    await signIn();
    await expectComplete();
    expect(await trials()).toEqual(before);
  });

  /** Signs in with Google in the browser of a native app and returns the one-time code for the app. */
  async function startNatively() {
    const { stateId } = await post("/auth/social/start", {
      provider: "google", returnTo: "nucleum://oauthsignin", callbackMode: "redirect",
      handoffMode: "session-token",
      handoffChallenge: createHash("sha256").update(verifier).digest("base64url")
    }) as unknown as { stateId: string };
    const callback = await app.request(new URL(
      `/auth/social/callback/google?code=test-native&state=${encodeURIComponent(stateId)}`, ACCOUNT_TEST_ORIGIN
    ));
    expect(callback.status).toBe(303);
    return new URLSearchParams(callback.headers.get("location")!.split("#")[1]).get("token")!;
  }
  const exchange = (code: string, path = "/auth/social/handoff/exchange") => post(path, { code, verifier });

  it("counts the code exchange of a native social signup as part of the signup", async () => {
    await failNext("trial");
    await exchange(await startNatively(), "/auth/social/handoff/exchange/");
    await expectWaiting();
    expect(await trials()).toEqual([]);

    await exchange(await startNatively());
    await expectComplete();
  });

  it("retries at the next native sign-in when the code of the signup was never exchanged", async () => {
    await failNext("trial");
    await startNatively();
    await expectWaiting();

    await exchange(await startNatively());
    await expectComplete();
  });

  it("keeps waiting when the code of the signup is exchanged after another sign-in", async () => {
    await failNext("trial");
    const signupCode = await startNatively();
    const signInCode = await startNatively();
    await failNext("trial");
    await exchange(signInCode);
    await exchange(signupCode);
    await expectWaiting();
    expect(await trials()).toEqual([]);

    await exchange(await startNatively());
    await expectComplete();
  });

  it("keeps waiting when a signed-in user sets a password, and retries at the next sign-in", async () => {
    await failNext("trial");
    const { handoff } = await exchange(await startNatively()) as unknown as { handoff: { token: string } };
    const { primaryEmail } = await user();
    const credentials = { email: primaryEmail, password, sessionMode: "bearer" };
    await post("/auth/sign-up/password", credentials, handoff.token);
    await expectWaiting();
    expect(await trials()).toEqual([]);

    await post("/auth/sign-in/password", credentials);
    await expectComplete();
  });

  it.each([
    { name: "the code of the signup is sent with spaces around it", change: (code: string) => ` ${code}\n` },
    { name: "no other write to the account works", change: (code: string) => code, failWrites: true }
  ])("counts the code exchange as part of the signup when $name", async ({ change, failWrites }) => {
    await failNext("trial");
    if (failWrites) vi.spyOn(harness.database, "updateMany").mockRejectedValue(failure);
    const code = await startNatively();
    await exchange(change(code));
    vi.mocked(harness.database.updateMany).mockRestore?.();
    await expectWaiting();
    expect(await trials()).toEqual([]);

    await exchange(await startNatively());
    await expectComplete();
  });

  it("stores no account without its mark", async () => {
    const transaction = harness.database.transaction.bind(harness.database);
    vi.spyOn(harness.database, "transaction").mockImplementationOnce((callback) =>
      transaction((trx) => callback(Object.assign(Object.create(trx) as typeof trx, {
        create: (params: Parameters<typeof trx.create>[0]) =>
          params.model === "widget_tokens" ? Promise.reject(failure) : trx.create(params)
      }))));
    const response = await postJson((request) => app.request(request), "/auth/sign-up/password", {}, {
      email, password, sessionMode: "bearer"
    });
    expect(response.ok).toBe(false);
    expect(await harness.database.findMany(users)).toEqual([]);
    expect(await marks()).toEqual([]);
  });

  it.each([
    { name: "leaves neither the account nor its mark", failMark: false },
    { name: "removes the account and reports a mark that cannot be removed", failMark: true }
  ])("$name when a step after the creation of the account fails the signup", async ({ failMark }) => {
    const store = harness.regionLookupStore;
    const setIfAbsent = store.setIfAbsent.bind(store);
    let marksBeforeFailure = 0;
    vi.spyOn(store, "setIfAbsent").mockImplementation(async (input) => {
      if (!input.key.startsWith("authfn:placement:")) return setIfAbsent(input);
      marksBeforeFailure = (await marks()).length;
      throw failure;
    });
    if (failMark) {
      const deleteMany = harness.database.deleteMany.bind(harness.database);
      vi.spyOn(harness.database, "deleteMany").mockImplementation((params) =>
        params.model === "widget_tokens" ? Promise.reject(failure) : deleteMany(params));
    }
    const response = await postJson((request) => app.request(request), "/auth/sign-up/password", {}, {
      email, password, sessionMode: "bearer"
    });
    expect(response.ok).toBe(false);
    expect(marksBeforeFailure).toBe(1);
    expect(await harness.database.findMany(users)).toEqual([]);
    expect(await marks()).toHaveLength(failMark ? 1 : 0);
    const events = harness.authEvents();
    expect(events.filter(({ type }) => type === "authfn.password.signup.rollback_failed")).toEqual([]);
    const reports = events.filter(({ metadata }) => metadata?.operation === "widget_tokens.delete");
    expect(reports).toHaveLength(failMark ? 1 : 0);
    expect(JSON.stringify(reports)).not.toContain(email);
  });

  it("keeps the mark when the owner of the email claims the account", async () => {
    await signUpWaiting();
    await failNext("trial");
    const signInWithCode = async () => {
      await post("/auth/otp/send", { purpose: "sign-in", email });
      const { code } = harness.delivery.latest(email)!;
      await post("/auth/otp/verify", { purpose: "sign-in", email, code, sessionMode: "bearer" });
    };
    await signInWithCode();
    expect(await harness.database.findMany({ ...users, model: "password_credentials" })).toEqual([]);
    await expectWaiting();

    await signInWithCode();
    await expectComplete();
  });

  it("keeps the mark out of the user, the sessions and every answer that reads them", async () => {
    const { token, session } = await signUpWaiting();
    const nucleus = { isBootstrapped: true, product: "nucleus", regionId: "local" };
    expect(session.metadata).toEqual({ nucleus });
    expect((await user()).metadata).toEqual({ nucleus });
    const response = await app.request(new Request(new URL("/auth/account", ACCOUNT_TEST_ORIGIN), {
      headers: { authorization: `Bearer ${token}` }
    }));
    expect(await response.json()).toMatchObject({ data: { user: { metadata: { nucleus } } } });
    const bootstrap = await post("/auth/nucleus/bootstrap", {}, token) as unknown as { user: UserRow };
    expect(bootstrap.user.metadata).toEqual({ nucleus });
    expect(await post("/auth/widget-token/revoke", {}, token)).toEqual({ revoked: 0 });
    await expectWaiting();
    const sessions = await harness.database.findMany<Session>({ ...users, model: "sessions" });
    expect(sessions).toMatchObject([{ metadata: { nucleus } }]);
  });

  it("stores the metadata of an API key as the caller sent it", async () => {
    await failNext("trial");
    const handle = (request: Request) => app.request(request);
    const headers = await signUpAccount(handle, email);
    const metadata = { signupBenefitsPending: true, nonce: "signup" };
    const created = await postJson(handle, "/auth/api-keys", headers, {
      name: "test key", scopes: ["nucleum:read"], metadata
    });
    expect(created.status, await created.text()).toBe(201);
    const keys = await harness.database.findMany({ ...users, model: "api_keys" });
    expect(keys).toMatchObject([{ metadata }]);
    expect(await marks()).toHaveLength(1);
  });

  it("removes the mark with the account", async () => {
    const { token } = await signUpWaiting();
    const response = await app.request(new Request(new URL("/auth/account", ACCOUNT_TEST_ORIGIN), {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "{}"
    }));
    expect(response.status, await response.text()).toBe(200);
    expect(await marks()).toEqual([]);
  });

  it("writes no mark and nothing at a sign-in where billing is switched off", async () => {
    await restart("off");
    await signUp({ signupBenefitsPending: true });
    expect(await marks()).toEqual([]);
    await signIn();
    await restart("on");
    await signIn();
    expect([await tiers(), await trials()]).toEqual([[], []]);
    expect(logError).not.toHaveBeenCalled();
  });
});
