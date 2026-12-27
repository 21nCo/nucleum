import { createHash } from "node:crypto";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { Logger } from "@logfn/core";
import { buildAccountServices, registerCoreRoutes, type AccountServices } from "../app.js";
import { resolveAccountAuthNamespace } from "../auth/constants.js";
import { createAccountTestHarness, type AccountTestHarness } from "../testing/harness.js";
import { ACCOUNT_TEST_ORIGIN, postJson } from "../testing/interface-requests.js";
import { DISCOUNT_TIER_MODEL } from "./eligibility/discount-tiers.schema.js";

const email = "retry-account@example.test";
const password = "test-password-long-enough";
const MARK = "signupBenefitsPending";
const failure = Object.assign(new Error(`test failure for ${email}`), { code: "TEST_FAILURE" });

type Step = "lookup" | "discount" | "trial";

interface Session {
  actorId: string;
  metadata: { nucleus: Record<string, unknown> };
}

interface UserRow {
  id: string;
  metadata: Record<string, unknown> & { nucleus: Record<string, unknown> };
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
    expect(text).not.toContain(MARK);
    return (JSON.parse(text) as { data: { token: string; session: Session } }).data;
  }

  const signUp = (profile?: Record<string, unknown>) =>
    post("/auth/sign-up/password", { email, password, sessionMode: "bearer", profile });
  const signIn = () => post("/auth/sign-in/password", { email, password, sessionMode: "bearer" });

  const users = { model: "users", where: [], namespace: resolveAccountAuthNamespace() };
  const user = async () => (await harness.database.findMany<UserRow>(users))[0]!;
  /** Expects the account to wait for its benefits: its mark holds its own user ID. */
  async function expectWaiting() {
    const { id, metadata } = await user();
    expect(metadata.nucleus[MARK]).toBe(id);
  }

  async function changeUser(data: Record<string, unknown>) {
    const { id } = await user();
    await harness.database.updateMany({ ...users, where: [{ field: "id", operator: "eq", value: id }], data });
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
    expect((await user()).metadata.nucleus).not.toHaveProperty(MARK);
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

  it("keeps a change of the account made in the same millisecond, just before the mark is taken away", async () => {
    await signUpWaiting();
    const transaction = harness.database.transaction.bind(harness.database);
    vi.spyOn(harness.database, "transaction").mockImplementationOnce(async (callback) => {
      const { metadata } = await user();
      await changeUser({ metadata: { ...metadata, disabled: true } });
      return transaction(callback);
    });
    await signIn();
    const { metadata } = await user();
    expect(metadata.disabled).toBe(true);
    expect(metadata.nucleus).not.toHaveProperty(MARK);
    expect(await trials()).toHaveLength(1);
  });

  it.each([true, "user_0000000000000000"])("ignores a mark of %s that an older build stored for the caller", async (sent) => {
    await restart("off");
    await signUp();
    const { metadata } = await user();
    await changeUser({ metadata: { ...metadata, nucleus: { ...metadata.nucleus, [MARK]: sent } } });
    await restart("on");
    const lookup = vi.spyOn((await services.getBillFn())!, "getEntitlements");
    const { session } = await signIn();
    expect(session.metadata.nucleus).not.toHaveProperty(MARK);
    expect(lookup).not.toHaveBeenCalled();
    expect([await tiers(), await trials()]).toEqual([[], []]);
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

  it("counts the first code exchange of a native social signup as part of the signup", async () => {
    const verifier = "test-verifier-".repeat(4);
    const handoffChallenge = createHash("sha256").update(verifier).digest("base64url");
    async function signInNatively(path: string) {
      const { stateId } = await post("/auth/social/start", {
        provider: "google", returnTo: "nucleum://oauthsignin", callbackMode: "redirect",
        handoffMode: "session-token", handoffChallenge
      }) as unknown as { stateId: string };
      const callback = await app.request(new URL(
        `/auth/social/callback/google?code=test-native&state=${encodeURIComponent(stateId)}`, ACCOUNT_TEST_ORIGIN
      ));
      expect(callback.status).toBe(303);
      const code = new URLSearchParams(callback.headers.get("location")!.split("#")[1]).get("token");
      await post(path, { code, verifier });
    }
    await failNext("trial");
    await signInNatively("/auth/social/handoff/exchange/");
    await expectWaiting();
    expect(await trials()).toEqual([]);

    await signInNatively("/auth/social/handoff/exchange");
    await expectComplete();
  });

  it.each([true, false, "user_0000000000000000"])("ignores a mark of %s that the caller sends at signup", async (sent) => {
    const profile = { nucleus: { [MARK]: sent } };
    await failNext("trial");
    await signUp(profile);
    await expectWaiting();
    await signIn();
    await expectComplete();
  });

  it("keeps the mark out of the session, the account details and bootstrap", async () => {
    const { token, session } = await signUpWaiting();
    expect(session.metadata.nucleus).toMatchObject({ isBootstrapped: true, product: "nucleus" });
    for (const path of ["/auth/session", "/auth/account", "/auth/account/"]) {
      const response = await app.request(new Request(new URL(path, ACCOUNT_TEST_ORIGIN), {
        headers: { authorization: `Bearer ${token}` }
      }));
      const text = await response.text();
      expect(response.status, text).toBe(200);
      expect(response.headers.get("x-request-id")).toEqual(expect.any(String));
      expect(text).toContain("isBootstrapped");
      expect(text).not.toContain(MARK);
    }
    await post("/auth/nucleus/bootstrap", {}, token);
    await expectWaiting();
    const sessions = await harness.database.findMany({ ...users, model: "sessions" });
    expect(JSON.stringify(sessions)).not.toContain(MARK);
  });

  it("writes no mark and nothing at a sign-in where billing is switched off", async () => {
    await restart("off");
    await signUp({ nucleus: { [MARK]: true } });
    expect((await user()).metadata.nucleus).not.toHaveProperty(MARK);
    await signIn();
    expect([await tiers(), await trials()]).toEqual([[], []]);
    expect(logError).not.toHaveBeenCalled();
  });
});
