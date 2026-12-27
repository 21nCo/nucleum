import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { Logger } from "@logfn/core";
import { buildAccountServices, registerCoreRoutes, type AccountServices } from "../app.js";
import { createAccountTestHarness, type AccountTestHarness } from "../testing/harness.js";
import { ACCOUNT_TEST_ORIGIN, postJson } from "../testing/interface-requests.js";
import { DISCOUNT_TIER_MODEL } from "./eligibility/discount-tiers.schema.js";
import { createSignupBenefits, type GrantSignupBenefits } from "./signup-benefits.js";

const email = "new-account@example.test";
const DAY_MS = 24 * 60 * 60 * 1000;

interface SignedUp {
  userId: string;
  token: string;
}

describe("signup benefits", () => {
  let harness: AccountTestHarness;
  let services: AccountServices;
  let app: Hono;
  let billingEnv: Record<string, string | undefined>;
  let grantSignupBenefits: GrantSignupBenefits;
  let logError: MockInstance<Logger["error"]>;

  beforeEach(() => {
    harness = createAccountTestHarness({ authority: ACCOUNT_TEST_ORIGIN, enableRateLimit: false });
    billingEnv = {};
    logError = vi.spyOn(harness.services.infra.logger, "error");
    services = buildAccountServices({
      infra: { ...harness.services.infra, billing: { env: () => billingEnv } },
      deployment: harness.services.deployment,
      integrations: harness.services.integrations
    });
    app = new Hono();
    registerCoreRoutes(app, services);
    grantSignupBenefits = createSignupBenefits({
      getBillFn: services.getBillFn,
      database: harness.database,
      logger: services.infra.logger
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await services.close();
    await harness.reset();
  });

  async function post<T>(path: string, body: Record<string, unknown>, token?: string): Promise<T> {
    const headers: HeadersInit = token ? { authorization: `Bearer ${token}` } : {};
    const response = await postJson((request) => app.request(request), path, headers, body);
    const answer = await response.json() as { data: T };
    expect(response.status, JSON.stringify(answer)).toBe(200);
    return answer.data;
  }

  function signedUp(data: { token?: string; session?: { actorId?: string } }): SignedUp {
    expect(data).toMatchObject({ token: expect.any(String), session: { actorId: expect.any(String) } });
    return { userId: data.session!.actorId!, token: data.token! };
  }

  const signUpWithPassword = async () =>
    signedUp(await post("/auth/sign-up/password", {
      email, password: "test-password-long-enough", sessionMode: "bearer"
    }));

  async function signUpWithCode() {
    await post("/auth/otp/send", { purpose: "sign-up", email });
    const { code } = harness.delivery.latest(email)!;
    return signedUp(await post("/auth/otp/verify", { purpose: "sign-up", email, code, sessionMode: "bearer" }));
  }

  async function signUpWithGoogle() {
    const { stateId } = await post<{ stateId: string }>("/auth/social/start", { provider: "google" });
    const callback = await app.request(new URL(
      `/auth/social/callback/google?code=test-new-account&state=${encodeURIComponent(stateId)}`, ACCOUNT_TEST_ORIGIN
    ));
    expect(callback.status).toBe(200);
    const { data } = await callback.json() as { data: { session: { actorId: string } } };
    return { userId: data.session.actorId };
  }

  const bootstrap = ({ token }: SignedUp) => post("/auth/nucleus/bootstrap", {}, token);
  const tiers = () => harness.database.findMany<{ userId: string; tier: number }>({ model: DISCOUNT_TIER_MODEL, where: [] });
  /**
   * Stores a tier for the test user beforehand. The trial race needs one, because the memory adapter
   * has no unique user ID for tiers; signup-benefits.postgres.test.ts races the discount itself.
   */
  const storeTier = (tier: number) =>
    harness.database.create({ model: DISCOUNT_TIER_MODEL, data: { userId: "test-user", tier } });
  const trials = () =>
    harness.database.findMany<{ id: string; startsAt: string; expiresAt: string }>({
      model: "entitlementGrants", where: [], namespace: "billfn"
    });

  async function expectBenefits(userId: string, tier = 35) {
    expect(await tiers()).toMatchObject([{ userId, tier }]);
    const granted = await trials();
    expect(granted).toMatchObject([{
      billingAccountId: `ba_user_${userId}`,
      planKey: "nucleus",
      kind: "trial",
      operator: { id: "authfn-signup", type: "service" }
    }]);
    const [{ startsAt, expiresAt }] = granted;
    expect(Math.abs(Date.parse(expiresAt) - Date.parse(startsAt) - 14 * DAY_MS)).toBeLessThan(60_000);
  }

  it.each([
    { name: "password", signUp: signUpWithPassword },
    { name: "code", signUp: signUpWithCode },
    { name: "social", signUp: signUpWithGoogle }
  ])("gives a $name signup the trial and the 35% discount", async ({ signUp }) => {
    const { userId } = await signUp();
    await expectBenefits(userId);
  });

  it("changes nothing on a second creation event", async () => {
    const user = await signUpWithPassword();
    const before = [await tiers(), await trials()];
    await grantSignupBenefits(user.userId);
    expect([await tiers(), await trials()]).toEqual(before);
    expect(logError).not.toHaveBeenCalled();
  });

  it("does not give the discount again to an account that has its trial", async () => {
    const user = await signUpWithPassword();
    await harness.database.deleteMany({ model: DISCOUNT_TIER_MODEL, where: [] });
    await grantSignupBenefits(user.userId);
    expect(await tiers()).toEqual([]);
  });

  it("accepts a trial that a simultaneous event granted first", async () => {
    const billing = (await services.getBillFn())!;
    const create = vi.spyOn(billing.services.grants, "create");
    await storeTier(35);
    await Promise.all([grantSignupBenefits("test-user"), grantSignupBenefits("test-user")]);
    expect(create).toHaveBeenCalledTimes(2);
    await expectBenefits("test-user");
    expect(logError).not.toHaveBeenCalled();
  });

  it("keeps the 50% discount an account already has", async () => {
    await storeTier(50);
    await grantSignupBenefits("test-user");
    await expectBenefits("test-user", 50);
  });

  it.each([
    { step: "discount", tiersAfterSignup: 0 },
    { step: "trial", tiersAfterSignup: 1 }
  ])("logs a failed $step, allows signup, and writes neither benefit on bootstrap", async ({ step, tiersAfterSignup }) => {
    const billing = (await services.getBillFn())!;
    const failure = Object.assign(new Error(`test failure for ${email}`), { code: "TEST_FAILURE" });
    if (step === "discount") vi.spyOn(harness.database, "upsert").mockRejectedValueOnce(failure);
    else vi.spyOn(billing.services.grants, "create").mockRejectedValueOnce(failure);

    const user = await signUpWithPassword();
    const tiersBeforeBootstrap = await tiers();
    expect(tiersBeforeBootstrap).toHaveLength(tiersAfterSignup);
    expect(await trials()).toEqual([]);
    expect(logError.mock.calls).toEqual([
      ["nucleus account signup benefit failed", { step, code: "TEST_FAILURE" }]
    ]);

    await bootstrap(user);
    expect(await tiers()).toEqual(tiersBeforeBootstrap);
    expect(await trials()).toEqual([]);
    expect(logError).toHaveBeenCalledTimes(1);
  });

  it("writes neither where billing is switched off", async () => {
    billingEnv.BILLFN_ENABLED = "false";
    await signUpWithPassword();
    expect([await tiers(), await trials()]).toEqual([[], []]);
    expect(logError).not.toHaveBeenCalled();
  });
});
