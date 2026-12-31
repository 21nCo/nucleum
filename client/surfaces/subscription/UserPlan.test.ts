import { fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BillingCycle,
  PlanStatus,
  PlanType,
  type IUserPlan
} from "@nucleum/schema/account/subscription";
import { createBillingCatalog } from "../../../services/account/src/billing/catalog/catalog";
import * as planOffer from "./userPlan.utils";

const mocks = vi.hoisted(() => {
  vi.stubEnv("VITE_PLANS", "7,60,200,15,144,450,30,300");
  return {
    account: { plan: undefined as unknown },
    initiateSubscription: vi.fn(),
    modifySubscription: vi.fn(),
    error: vi.fn()
  };
});

vi.mock("@nucleum/client/runtime/account/account.store", async () => {
  const { readable } = await import("svelte/store");
  return { default: readable(mocks.account) };
});
vi.mock("@nucleum/client/runtime/context.store", async () => {
  const { readable } = await import("svelte/store");
  return { default: readable({ isEmbed: false }) };
});
vi.mock("@nucleum/shared-state/app-context/app.store", async () => {
  const { readable } = await import("svelte/store");
  return { appStore: readable({ product: "nucleum" }) };
});
vi.mock("@nucleum/surfaces/subscription/subscription", () => ({
  subscription: mocks
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { error: mocks.error }
}));
vi.mock("@nucleum/shared-state/commands/command-host", () => ({
  requireCommandHost: vi.fn()
}));
vi.mock(
  "@nucleum/shell/navigation/components/FullScreenCloseButton.svelte",
  async () => import("../../../tests/fixtures/components/EmptyStub.svelte")
);
vi.mock(
  "@nucleum/surfaces/subscription/elements/PlanIcon.svelte",
  async () => import("../../../tests/fixtures/components/EmptyStub.svelte")
);
vi.mock(
  "@nucleum/surfaces/subscription/BillingAddressCapture.svelte",
  async () => import("../../../tests/fixtures/components/BillingAddressStub.svelte")
);
vi.mock(
  "@21n/ui/elements/dropdown/DropDown.svelte",
  async () => import("../../../tests/fixtures/components/DropDownStub.svelte")
);

import UserPlan from "./UserPlan.svelte";

const NEW_PRO_TERMS = /\$195 today, then \$300 every year from .*2027/;
const proCatalog = createBillingCatalog("test_mode", {
  monthly: "fake-pro-monthly",
  yearly: "fake-pro-yearly",
  firstYearCode: "FAKE-FIRST-YEAR"
});

/** Supplies the offer BillFn checkout will unlock to exercise the prepared screen. */
function openPlans(plan: IUserPlan, withBillFnOffer = false) {
  if (withBillFnOffer) {
    const resolveOfferedPlans = planOffer.resolveOfferedPlans;
    vi.spyOn(planOffer, "resolveOfferedPlans").mockImplementation((plan, isApple) =>
      resolveOfferedPlans(plan, isApple, proCatalog)
    );
  }
  mocks.account.plan = plan;
  return render(UserPlan).container;
}

const newAccount: IUserPlan = { plan: PlanType.TRIAL, discount: { first: 35 } };
const syncCustomer: IUserPlan = {
  plan: PlanType.CLOUD_SYNC,
  cycle: BillingCycle.MONTHLY,
  status: PlanStatus.ACTIVE,
  paymentDate: new Date("2026-12-20T12:00:00"),
  discount: { first: 50 }
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: new Date("2026-12-30T12:00:00"), toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("plan screen with new Pro", () => {
  it.each([
    { name: "a new account", plan: newAccount },
    {
      name: "an early account",
      plan: { plan: PlanType.TRIAL, discount: { first: 50 } }
    },
    { name: "an early account that has paid before", plan: syncCustomer }
  ])("shows $name both amounts and the renewal date", ({ plan }) => {
    const container = openPlans(plan, true);
    expect(container).toHaveTextContent("$25.00 per month billed yearly");
    expect(container).toHaveTextContent(NEW_PRO_TERMS);
    expect(container).toHaveTextContent("-17%");
    expect(container).toHaveTextContent("-29%");
    expect(container).not.toHaveTextContent("$150");
  });

  it("sells Pro monthly for $30, and leaves it out of the lifetime choice", async () => {
    const container = openPlans(newAccount, true);
    await fireEvent.click(screen.getByRole("button", { name: /Billed monthly/ }));
    expect(container).toHaveTextContent("$30");
    expect(screen.getAllByRole("button", { name: /Choose Plan/ })).toHaveLength(2);

    await fireEvent.click(screen.getByRole("button", { name: /Lifetime/ }));
    expect(container).toHaveTextContent("$200");
    expect(screen.getAllByRole("button", { name: /Choose Plan/ })).toHaveLength(1);
  });

  it.each([
    { name: "a purchase", plan: newAccount, action: /Choose Plan/, index: 1 },
    { name: "an upgrade from Sync", plan: syncCustomer, action: /Upgrade/, index: 0 }
  ])(
    "repeats the terms before $name and never sends it to the old payment routes",
    async ({ plan, action, index }) => {
      const container = openPlans(plan, true);
      await fireEvent.click(
        screen.getAllByRole("button", { name: action })[index]
      );
      expect(container).toHaveTextContent(NEW_PRO_TERMS);

      await fireEvent.click(
        screen.getByRole("button", { name: /Proceed to Payment/ })
      );
      expect(mocks.error).toHaveBeenCalledOnce();
      expect(mocks.initiateSubscription).not.toHaveBeenCalled();
      expect(mocks.modifySubscription).not.toHaveBeenCalled();
    }
  );

  it("still sells Sync through the old payment routes", async () => {
    openPlans(newAccount);
    await fireEvent.click(
      screen.getAllByRole("button", { name: /Choose Plan/ })[0]
    );
    await fireEvent.click(
      screen.getByRole("button", { name: /Proceed to Payment/ })
    );
    expect(mocks.initiateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: PlanType.CLOUD_SYNC,
        cycle: BillingCycle.YEARLY
      })
    );
  });

  it("keeps today's prices and lifetime choice when the web purchase uses the old routes", async () => {
    const container = openPlans(newAccount);
    expect(container).toHaveTextContent("-20%");
    expect(container).not.toHaveTextContent(/\$25\.00|-17%|every year from/);
    await fireEvent.click(screen.getByRole("button", { name: /Lifetime/ }));
    expect(screen.getAllByRole("button", { name: /Choose Plan/ })).toHaveLength(2);
  });

  it("shows a present Nucleus customer today's offer", () => {
    const container = openPlans({
      ...syncCustomer,
      plan: PlanType.NUCLEUS,
      discount: undefined
    }, true);
    expect(container).toHaveTextContent("$144");
    expect(container).toHaveTextContent("-20%");
    expect(container).not.toHaveTextContent(/\$300|-17%|every year from/);
  });
});
