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
  let billingEnv: Record<string, string | undefined>;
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
  const mark = async () => (await user()).metadata.nucleus[MARK];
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
    expect(await mark()).toBe(true);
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
    expect(await mark()).toBe(true);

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
    expect(await mark()).toBe(true);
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
    billingEnv.BILLFN_ENABLED = "false";
    await signUp();
    await services.close();
    billingEnv = {};
    services = buildAccountServices({
      infra: { ...harness.services.infra, billing: { env: () => billingEnv } },
      deployment: harness.services.deployment,
      integrations: harness.services.integrations
    });
    app = new Hono();
    registerCoreRoutes(app, services);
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

  it("keeps a change of the account that arrives while the mark is taken away", async () => {
    await signUpWaiting();
    const updateMany = harness.database.updateMany.bind(harness.database);
    vi.spyOn(harness.database, "updateMany").mockImplementation(async (params) => {
      if (params.data.metadata) {
        const { metadata } = await user();
        await harness.database.update({
          ...users,
          where: [{ field: "id", operator: "eq", value: (await user()).id }],
          data: { metadata: { ...metadata, disabled: true }, updatedAt: new Date(Date.now() + 1000) }
        });
      }
      return updateMany(params);
    });
    await signIn();
    expect((await user()).metadata).toMatchObject({ disabled: true, nucleus: { [MARK]: true } });
    expect(await trials()).toHaveLength(1);
  });

  it.each([true, false])("ignores a mark of %s that the caller sends at signup", async (sent) => {
    const profile = { nucleus: { [MARK]: sent } };
    await failNext("trial");
    await signUp(profile);
    expect(await mark()).toBe(true);
    await signIn();
    await expectComplete();
  });

  it("keeps the mark out of the session, the account details and bootstrap", async () => {
    const { token, session } = await signUpWaiting();
    expect(session.metadata.nucleus).toMatchObject({ isBootstrapped: true, product: "nucleus" });
    for (const path of ["/auth/session", "/auth/account"]) {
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
    expect(await mark()).toBe(true);
    const sessions = await harness.database.findMany({ ...users, model: "sessions" });
    expect(JSON.stringify(sessions)).not.toContain(MARK);
  });

  it("writes no mark and nothing at a sign-in where billing is switched off", async () => {
    billingEnv.BILLFN_ENABLED = "false";
    await signUp({ nucleus: { [MARK]: true } });
    expect((await user()).metadata.nucleus).not.toHaveProperty(MARK);
    await signIn();
    expect([await tiers(), await trials()]).toEqual([[], []]);
    expect(logError).not.toHaveBeenCalled();
  });
});
