import { fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BillingCycle,
  PlanStatus,
  PlanType,
  type IUserPlan
} from "@nucleum/schema/account/subscription";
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
const proPrices = { monthly: 30, yearly: 300, firstYear: 195 };

/** Supplies the offer BillFn checkout will unlock to exercise the prepared screen. */
function openPlans(plan: IUserPlan, withBillFnOffer = false, prices = proPrices) {
  if (withBillFnOffer) {
    const resolveOfferedPlans = planOffer.resolveOfferedPlans;
    vi.spyOn(planOffer, "resolveOfferedPlans").mockImplementation((plan, isApple) =>
      resolveOfferedPlans(plan, isApple, prices)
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
  it.each([360, 400])("omits the Pro savings badge at $%s a year", (yearly) => {
    openPlans(newAccount, true, { ...proPrices, yearly });

    expect(screen.getByText(new RegExp(`\\$${yearly} every year`))).toBeInTheDocument();
    expect(screen.getAllByText(/^--?\d+%$/)).toEqual([screen.getByText("-29%")]);
  });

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

  it.each([
    {
      name: "a new Sync purchase",
      currentPlan: newAccount,
      action: /Choose Plan/,
      method: mocks.initiateSubscription,
      targetPlan: PlanType.CLOUD_SYNC
    },
    {
      name: "an upgrade from Sync",
      currentPlan: syncCustomer,
      action: /Upgrade/,
      method: mocks.modifySubscription,
      targetPlan: PlanType.NUCLEUS
    }
  ])("sends the submitted billing address through the old payment routes for $name", async ({
    currentPlan, action, method, targetPlan
  }) => {
    openPlans(currentPlan);
    await fireEvent.click(screen.getAllByRole("button", { name: action })[0]);
    await fireEvent.click(
      screen.getByRole("button", { name: /Proceed to Payment/ })
    );
    expect(method).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: targetPlan,
        cycle: BillingCycle.YEARLY,
        billing: expect.objectContaining({ name: "Fake Name", country: "US" })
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

  it("uses the legacy rates in every period even with extra Pro rates configured", async () => {
    const container = openPlans({ plan: PlanType.TRIAL });
    expect(container).toHaveTextContent("$60 /year");
    expect(container).toHaveTextContent("$144 /year");

    await fireEvent.click(screen.getByRole("button", { name: /Billed monthly/ }));
    expect(container).toHaveTextContent("$7 /month");
    expect(container).toHaveTextContent("$15 /month");

    await fireEvent.click(screen.getByRole("button", { name: /Lifetime/ }));
    expect(container).toHaveTextContent("$200 one-time");
    expect(container).toHaveTextContent("$450 one-time");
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
