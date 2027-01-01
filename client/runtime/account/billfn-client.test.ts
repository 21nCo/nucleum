import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createNucleumBillFnClient,
  readEntitledPlan
} from "@nucleum/client/runtime/account/billfn-client";
import {
  doesEntitlementGrantAccess,
  mapEntitlementsToUserPlan,
  type BillFnCatalog,
  type BillFnEntitlements
} from "@nucleum/client/runtime/account/billfn-plan";
import {
  determineIfActiveSubscriber,
  determineIfPlanIsActive,
  determineIfSubscriptionExpired
} from "@nucleum/client/runtime/account/plan.utils";
import { clearStoredCloudAuthState } from "@nucleum/client/runtime/account/auth";
import { clientStorage } from "@nucleum/persistence/client-storage";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import { PaymentProvider } from "@nucleum/schema/account/payment-provider";
import {
  BillingCycle,
  PlanStatus,
  PlanType,
  TrialPlanType
} from "@nucleum/schema/account/subscription";
import { createBillingCatalog } from "../../../services/account/src/billing/catalog/catalog";

const REGION = "useast";
const STARTS_AT = "2026-12-01T00:00:00.000Z";
const EXPIRES_AT = "2027-01-01T00:00:00.000Z";
const catalog: BillFnCatalog = createBillingCatalog("test_mode");
const csrfCookie = "fake.csrf";
const fetchMock = vi.fn<typeof fetch>();

type Entitlements = NonNullable<BillFnEntitlements["entitlements"]>;
type Subscription = NonNullable<BillFnEntitlements["subscription"]>;

function entitlementsOf(
  entitlements: Partial<Entitlements> | null,
  rest: {
    subscription?: Partial<Subscription>;
    grants?: BillFnEntitlements["grants"];
  } = {}
): BillFnEntitlements {
  const stamps = { createdAt: STARTS_AT, updatedAt: STARTS_AT };
  return {
    billingAccount: {
      id: "fake-account",
      ownerType: "user",
      ownerId: "fake-user",
      ...stamps
    },
    entitlements: entitlements && {
      id: "fake-entitlement",
      billingAccountId: "fake-account",
      planKey: "nucleus",
      status: "active",
      features: {},
      limits: {},
      effectiveAt: STARTS_AT,
      expiresAt: EXPIRES_AT,
      ...stamps,
      ...entitlements
    },
    subscription: rest.subscription
      ? {
          id: "fake-subscription",
          billingAccountId: "fake-account",
          planKey: "nucleus",
          priceId: "nucleus_monthly",
          provider: "dodo",
          status: "active",
          currentPeriodStart: STARTS_AT,
          currentPeriodEnd: EXPIRES_AT,
          autoRenew: true,
          ...stamps,
          ...rest.subscription
        }
      : null,
    grants: rest.grants ?? []
  };
}

function grantOf(
  kind: "trial" | "comp",
  status: "active" | "expired"
): BillFnEntitlements["grants"][number] {
  return {
    id: `fake-${kind}`,
    kind,
    planKey: "nucleus",
    status,
    startsAt: STARTS_AT,
    expiresAt: EXPIRES_AT,
    revokedAt: null
  };
}

function answer(routes: Record<string, () => Response | Promise<Response>>) {
  fetchMock.mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    const route = routes[path];
    if (!route) throw new Error(`Unexpected request: ${path}`);
    return route();
  });
}

const succeed = (data: unknown) => () => Response.json({ ok: true, data });
const refuse = (status: number) => () =>
  Response.json(
    { ok: false, error: { code: "FAKE_ERROR", message: "Fake error" } },
    { status }
  );

function sentRequest(index = 0) {
  const [url, init] = fetchMock.mock.calls[index];
  return { url: String(url), init, headers: new Headers(init?.headers) };
}

beforeEach(async () => {
  await clearStoredCloudAuthState();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("VITE_ACCOUNT_BASE_URL_TEMPLATE", "https://{region}.fake.test");
  vi.stubEnv("VITE_ACCOUNT_COOKIE_PREFIX", "fake");
  document.cookie = `${csrfCookie}=fake-csrf; path=/`;
});

afterEach(async () => {
  document.cookie = `${csrfCookie}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  await clientStorage.remove(ClientStorageKey.AUTHFN_TOKEN);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("mapEntitlementsToUserPlan", () => {
  it.each([
    { priceId: "nucleus_pro_monthly", periodEnd: "2027-01-05T00:00:00.000Z" },
    { priceId: "nucleus_pro_yearly", periodEnd: "2028-01-05T00:00:00.000Z" },
    { priceId: "nucleus_pro_yearly", periodEnd: undefined },
    { priceId: "nucleus_monthly", periodEnd: "2027-01-05T00:00:00.000Z" }
  ])("maps the billing date and expiration for $priceId with period end $periodEnd", ({ priceId, periodEnd }) => {
    const proCatalog = createBillingCatalog("test_mode", {
      monthly: "fake-pro-monthly",
      yearly: "fake-pro-yearly",
      firstYearCode: "FAKE-FIRST-YEAR"
    });
    const plan = mapEntitlementsToUserPlan(
      entitlementsOf({}, { subscription: { priceId, currentPeriodEnd: periodEnd } }),
      proCatalog
    );

    expect(plan?.entitlementExpiresAt).toEqual(new Date(EXPIRES_AT));
    const renewalDate = priceId === "nucleus_monthly" ? EXPIRES_AT : periodEnd;
    expect(plan?.renewalDate).toEqual(renewalDate ? new Date(renewalDate) : undefined);
  });

  it("checks the entitlement expiration independently of the later Pro billing date", () => {
    const plan = {
      plan: PlanType.NUCLEUS,
      cycle: BillingCycle.MONTHLY,
      entitlementExpiresAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
      renewalDate: new Date(Date.now() + 24 * 60 * 60 * 1000)
    };

    expect(determineIfSubscriptionExpired(plan)).toEqual({ isExpired: true, isWithinBuffer: false });
  });

  it.each([
    { priceId: "nucleus_monthly", cycle: BillingCycle.MONTHLY, marker: undefined },
    { priceId: "nucleus_pro_monthly", cycle: BillingCycle.MONTHLY, marker: "nucleus_pro_monthly" },
    { priceId: "nucleus_pro_yearly", cycle: BillingCycle.YEARLY, marker: "nucleus_pro_yearly" }
  ])("keeps the Pro marker only for Pro prices ($priceId)", ({ priceId, cycle, marker }) => {
    const proCatalog = createBillingCatalog("test_mode", {
      monthly: "fake-pro-monthly",
      yearly: "fake-pro-yearly",
      firstYearCode: "FAKE-FIRST-YEAR"
    });
    const plan = mapEntitlementsToUserPlan(
      entitlementsOf({}, { subscription: { priceId } }), proCatalog
    );
    expect(plan).toMatchObject({ plan: PlanType.NUCLEUS, status: PlanStatus.ACTIVE, cycle });
    if (marker) expect(plan?.proPriceId).toBe(marker);
    else expect(plan).not.toHaveProperty("proPriceId");
  });

  it.each([
    { status: "trialing", hasAccess: true, planStatus: PlanStatus.ACTIVE },
    { status: "active", hasAccess: true, planStatus: PlanStatus.ACTIVE },
    { status: "grace", hasAccess: true, planStatus: PlanStatus.ACTIVE },
    { status: "inactive", hasAccess: false, planStatus: PlanStatus.CANCELLED }
  ] as const)(
    "carries a paid plan's $status status and expiry",
    ({ status, hasAccess, planStatus }) => {
      const plan = mapEntitlementsToUserPlan(
        entitlementsOf({ status }),
        catalog
      );

      expect(plan).toMatchObject({
        plan: PlanType.NUCLEUS,
        status: planStatus,
        entitlementStatus: status,
        entitlementExpiresAt: new Date(EXPIRES_AT)
      });
      expect(doesEntitlementGrantAccess(status)).toBe(hasAccess);
    }
  );

  it.each([
    { planKey: "memotron-sync", planType: PlanType.CLOUD_SYNC },
    { planKey: "pointron-sync", planType: PlanType.CLOUD_SYNC },
    { planKey: "nucleus", planType: PlanType.NUCLEUS }
  ])("maps $planKey to $planType", ({ planKey, planType }) => {
    expect(
      mapEntitlementsToUserPlan(entitlementsOf({ planKey }), catalog)?.plan
    ).toBe(planType);
  });

  it.each([
    {
      name: "a running trial",
      status: "trialing",
      grantStatus: "active",
      grant: { id: "fake-trial", kind: "trial", expiresAt: EXPIRES_AT }
    },
    {
      name: "an ended trial",
      status: "inactive",
      grantStatus: "expired",
      grant: undefined
    }
  ] as const)("maps $name to the trial plan", ({ status, grantStatus, grant }) => {
    const data = entitlementsOf(
      { status, grant, sourceEventId: "grant:fake-trial" },
      { grants: [grantOf("trial", grantStatus)] }
    );

    expect(mapEntitlementsToUserPlan(data, catalog)).toEqual({
      plan: PlanType.TRIAL,
      trialPlan: {
        plan: TrialPlanType.TWO_WEEKS,
        expiry: new Date(EXPIRES_AT)
      },
      entitlementStatus: status,
      entitlementExpiresAt: new Date(EXPIRES_AT)
    });
  });

  it("keeps the plan of a comp grant and of a paid plan bought after a trial", () => {
    const comp = entitlementsOf({
      grant: { id: "fake-comp", kind: "comp", expiresAt: EXPIRES_AT }
    });
    const paid = entitlementsOf(
      { sourceEventId: "fake-payment" },
      { grants: [grantOf("trial", "expired")] }
    );

    expect(mapEntitlementsToUserPlan(comp, catalog)?.plan).toBe(
      PlanType.NUCLEUS
    );
    expect(mapEntitlementsToUserPlan(paid, catalog)?.plan).toBe(
      PlanType.NUCLEUS
    );
  });

  it.each([
    {
      name: "a renewing monthly plan",
      subscription: {},
      expected: {
        cycle: BillingCycle.MONTHLY,
        provider: PaymentProvider.SELF,
        status: PlanStatus.ACTIVE,
        isCancelled: false
      }
    },
    {
      name: "a monthly plan cancelled before its end",
      subscription: { autoRenew: false },
      expected: {
        cycle: BillingCycle.MONTHLY,
        status: PlanStatus.CANCELLED,
        isCancelled: true
      }
    },
    {
      name: "a one-time lifetime plan",
      subscription: { priceId: "nucleus_lifetime_tier-50", autoRenew: false },
      expected: {
        cycle: BillingCycle.LIFETIME,
        status: PlanStatus.ACTIVE,
        isCancelled: false
      }
    }
  ])("adds the billing details of $name", ({ subscription, expected }) => {
    expect(
      mapEntitlementsToUserPlan(entitlementsOf({}, { subscription }), catalog)
    ).toMatchObject({ ...expected, paymentDate: new Date(STARTS_AT) });
  });

  it("refuses a plan key the catalog does not name", () => {
    expect(() =>
      mapEntitlementsToUserPlan(
        entitlementsOf({ planKey: "fake-plan" }),
        catalog
      )
    ).toThrow("Unknown BillFn plan key: fake-plan");
  });

  it.each([
    {
      name: "a running trial",
      status: "trialing",
      grantStatus: "active",
      grant: { id: "fake-trial", kind: "trial", expiresAt: EXPIRES_AT }
    },
    {
      name: "an ended trial",
      status: "inactive",
      grantStatus: "expired",
      grant: undefined
    }
  ] as const)(
    "refuses $name of a plan the catalog no longer names",
    ({ status, grantStatus, grant }) => {
      const data = entitlementsOf(
        {
          planKey: "fake-plan",
          status,
          grant,
          sourceEventId: "grant:fake-trial"
        },
        {
          grants: [{ ...grantOf("trial", grantStatus), planKey: "fake-plan" }]
        }
      );

      expect(() => mapEntitlementsToUserPlan(data, catalog)).toThrow(
        "Unknown BillFn plan key: fake-plan"
      );
    }
  );
});

describe("plan helpers on a mapped plan", () => {
  it.each([
    {
      name: "an ended paid plan",
      status: "inactive",
      subscription: undefined,
      isActive: false
    },
    {
      name: "an ended paid plan with its subscription",
      status: "inactive",
      subscription: { autoRenew: false },
      isActive: false
    },
    {
      name: "a cancelled subscription that is still running",
      status: "active",
      subscription: { autoRenew: false },
      isActive: true
    }
  ] as const)(
    "reads $name as active: $isActive",
    ({ status, subscription, isActive }) => {
      const plan = mapEntitlementsToUserPlan(
        entitlementsOf({ status }, { subscription }),
        catalog
      );

      expect(plan).toMatchObject({
        plan: PlanType.NUCLEUS,
        status: PlanStatus.CANCELLED
      });
      expect(determineIfPlanIsActive(plan!)).toBe(isActive);
      expect(determineIfActiveSubscriber(plan!)).toBe(isActive);
    }
  );

  it("keeps a cancelled plan without an entitlement status active", () => {
    const plan = { plan: PlanType.NUCLEUS, status: PlanStatus.CANCELLED };

    expect(determineIfPlanIsActive(plan)).toBe(true);
    expect(determineIfActiveSubscriber(plan)).toBe(true);
  });
});

describe("createNucleumBillFnClient", () => {
  it("sends a cookie session's CSRF token on a mutation and not on a read", async () => {
    answer({
      "/billfn/subscriptions/cancel": succeed({}),
      "/billfn/entitlements": succeed(entitlementsOf(null))
    });
    const client = await createNucleumBillFnClient(REGION);

    await client.cancelSubscription({});
    await client.getEntitlements();

    const mutation = sentRequest(0);
    expect(mutation.url).toBe(
      "https://useast.fake.test/billfn/subscriptions/cancel"
    );
    expect(mutation.init?.credentials).toBe("include");
    expect(mutation.headers.get("x-authfn-csrf")).toBe("fake-csrf");
    expect(mutation.headers.get("content-type")).toBe("application/json");
    expect(mutation.headers.has("authorization")).toBe(false);
    const read = sentRequest(1);
    expect(read.init?.credentials).toBe("include");
    expect(read.headers.has("x-authfn-csrf")).toBe(false);
  });

  it("sends only the token of a bearer session, on reads and mutations", async () => {
    vi.stubEnv("VITE_NATIVE_EMBED", "true");
    await clientStorage.set(ClientStorageKey.AUTHFN_TOKEN, "fake-token");
    answer({
      "/billfn/subscriptions/cancel": succeed({}),
      "/billfn/entitlements": succeed(entitlementsOf(null))
    });
    const client = await createNucleumBillFnClient(REGION);

    await client.cancelSubscription({});
    await client.getEntitlements();

    for (const { init, headers } of [sentRequest(0), sentRequest(1)]) {
      expect(init?.credentials).toBe("omit");
      expect(headers.get("authorization")).toBe("Bearer fake-token");
      expect(headers.has("x-authfn-csrf")).toBe(false);
    }
  });
});

describe("readEntitledPlan", () => {
  it("reads the plan, and no plan for an account that never had one", async () => {
    answer({
      "/billfn/entitlements": succeed(entitlementsOf({})),
      "/billfn/catalog": succeed(catalog)
    });
    expect(await readEntitledPlan(REGION)).toMatchObject({
      status: "resolved",
      plan: { plan: PlanType.NUCLEUS, entitlementStatus: "active" }
    });

    answer({
      "/billfn/entitlements": succeed(entitlementsOf(null)),
      "/billfn/catalog": succeed(catalog)
    });
    expect(await readEntitledPlan(REGION)).toEqual({
      status: "resolved",
      plan: undefined
    });
  });

  const entitled = succeed(entitlementsOf({}));
  it.each([
    { name: "a server error", entitlements: refuse(500), plans: succeed(catalog) },
    { name: "a missing session", entitlements: refuse(401), plans: refuse(401) },
    { name: "a failed catalog read", entitlements: entitled, plans: refuse(503) },
    {
      name: "a network failure",
      entitlements: () => Promise.reject(new Error("Fake network failure")),
      plans: succeed(catalog)
    },
    {
      name: "an unknown plan key",
      entitlements: succeed(entitlementsOf({ planKey: "fake-plan" })),
      plans: succeed(catalog)
    }
  ])("reports $name as unavailable, not as no plan", async ({ entitlements, plans }) => {
    answer({ "/billfn/entitlements": entitlements, "/billfn/catalog": plans });

    const read = await readEntitledPlan(REGION);

    expect(read).toEqual({ status: "unavailable", error: expect.anything() });
  });
});
