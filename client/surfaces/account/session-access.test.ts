import { beforeEach, describe, expect, it, vi } from "vitest";
import { writable, get } from "svelte/store";
import type { UserAccount } from "@nucleum/client/runtime/account/account.type";
import {
  UserDataMode,
  UserSessionType
} from "@nucleum/client/runtime/account/account.type";
import {
  PlanStatus,
  PlanType,
  type IUserPlan
} from "@nucleum/schema/account/subscription";
import type { EntitledUserPlan } from "@nucleum/client/runtime/account/billfn-plan";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  refreshPlan: vi.fn(),
  gotoPath: vi.fn(),
  storageGet: vi.fn(),
  storageSet: vi.fn(),
  startUploadReplay: vi.fn(),
  ticket: { signal: new AbortController().signal, generation: 1 }
}));
const account = vi.hoisted(() => ({ current: undefined as any }));
vi.mock("@nucleum/client/runtime/account/account.store", () => ({
  default: {
    subscribe: (run: any) => account.current.subscribe(run),
    update: (run: any) => account.current.update(run),
    get: () => get(account.current)
  }
}));
vi.mock("@nucleum/client/runtime/account/auth", () => ({
  resolveAuthSession: mocks.resolve
}));
vi.mock("./account-session", () => ({
  accountSession: { refreshPlanData: mocks.refreshPlan }
}));
vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { gotoPath: mocks.gotoPath }
}));
vi.mock("@nucleum/persistence/client-storage", () => ({
  clientStorage: { get: mocks.storageGet, set: mocks.storageSet }
}));
const replay = vi.hoisted(() => ({ abandon: vi.fn() }));
vi.mock("@nucleum/surfaces/account/account-upload-replay", () => ({
  abandonSessionResolution: replay.abandon,
  beginSessionResolution: () => mocks.ticket,
  startUploadReplayForSession: mocks.startUploadReplay
}));
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn() }
}));

import { performLoginStatusCheck } from "./session-access";

describe("product-configured account access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    account.current = writable<UserAccount>({
      dataMode: UserDataMode.CLOUD,
      sessionType: UserSessionType.RETURNING
    });
    mocks.storageGet.mockResolvedValue(null);
  });

  it("allows offline-only sessions without requiring a cloud plan", async () => {
    mocks.resolve.mockResolvedValue({ status: "offline-only" });
    expect(await performLoginStatusCheck(PlanType.NUCLEUS)).toBe(true);
    expect(mocks.refreshPlan).not.toHaveBeenCalled();
  });

  it("enforces the required plan for cached cloud sessions without imposing it on other products", async () => {
    account.current.update((value: UserAccount) => ({
      ...value,
      plan: { plan: "other" }
    }));
    mocks.resolve.mockResolvedValue({ status: "cached-cloud" });
    expect(await performLoginStatusCheck(PlanType.NUCLEUS)).toBe(false);
    expect(mocks.gotoPath).toHaveBeenCalledWith("/error/access-denied");
    expect(await performLoginStatusCheck()).toBe(true);
  });

  it("preserves cached-cloud access with no cached plan", async () => {
    mocks.resolve.mockResolvedValue({ status: "cached-cloud" });
    expect(await performLoginStatusCheck(PlanType.NUCLEUS)).toBe(true);
  });

  it("clears expired sessions and keeps unavailable sessions intact", async () => {
    mocks.resolve.mockResolvedValue({
      status: "unavailable",
      error: "offline"
    });
    expect(await performLoginStatusCheck()).toBe(false);
    expect(get<UserAccount>(account.current).dataMode).toBe(UserDataMode.CLOUD);
    mocks.resolve.mockResolvedValue({ status: "expired" });
    expect(await performLoginStatusCheck()).toBe(false);
    expect(get<UserAccount>(account.current).dataMode).toBe(UserDataMode.NONE);
    expect(mocks.gotoPath).toHaveBeenLastCalledWith("/account/login", {
      queryParams: { msg: "expired" },
      replaceState: true
    });
  });

  it("hydrates a fresh session before enforcing the refreshed plan", async () => {
    mocks.resolve.mockResolvedValue({
      status: "authenticated",
      session: {
        id: "session",
        actorId: "123",
        primaryEmail: "test@example.test",
        metadata: { nucleus: { isBootstrapped: true } }
      },
      storedState: {}
    });
    mocks.refreshPlan.mockResolvedValue({
      status: "resolved",
      plan: { plan: PlanType.NUCLEUS }
    });
    expect(await performLoginStatusCheck(PlanType.NUCLEUS)).toBe(true);
    expect(get<UserAccount>(account.current).userInfo?.id).toBe("user:123");
    expect(mocks.storageSet).toHaveBeenCalledTimes(2);
    expect(mocks.refreshPlan).toHaveBeenCalledOnce();
    expect(mocks.gotoPath).not.toHaveBeenCalled();
  });

  it("abandons its session resolution when resolving the session fails", async () => {
    mocks.resolve.mockRejectedValueOnce(
      new Error("stored session read failed")
    );
    await expect(performLoginStatusCheck()).rejects.toThrow();
    expect(replay.abandon).toHaveBeenCalledWith(mocks.ticket);
    expect(mocks.startUploadReplay).not.toHaveBeenCalled();
  });

  it("abandons its session resolution when storing the live session fails", async () => {
    mocks.resolve.mockResolvedValue({
      status: "authenticated",
      session: { id: "session", actorId: "123", metadata: {} },
      storedState: {}
    });
    mocks.storageSet.mockRejectedValueOnce(new Error("storage write failed"));
    await expect(performLoginStatusCheck()).rejects.toThrow();
    expect(replay.abandon).toHaveBeenCalledWith(mocks.ticket);
    expect(mocks.startUploadReplay).not.toHaveBeenCalled();
  });

  it("applies every resolved session to the account upload replay once", async () => {
    const applied = async (resolution: object) => {
      mocks.startUploadReplay.mockClear();
      mocks.resolve.mockResolvedValue(resolution);
      await performLoginStatusCheck();
      expect(mocks.resolve.mock.lastCall?.[0].signal).toBe(mocks.ticket.signal);
      return mocks.startUploadReplay.mock.calls;
    };
    for (const resolution of [
      { status: "cached-cloud" },
      {
        status: "authenticated",
        session: { id: "session", actorId: "123", metadata: {} },
        storedState: {}
      },
      { status: "offline-only" },
      { status: "unavailable" },
      { status: "expired" },
      { status: "signed-out" }
    ]) {
      const calls = await applied(resolution);
      expect(calls).toEqual([[resolution, mocks.ticket]]);
      expect(calls[0][1]).toBe(mocks.ticket);
    }
  });

  describe("the Sync and Nucleus plan requirement", () => {
    const requiredPlans = [PlanType.CLOUD_SYNC, PlanType.NUCLEUS];

    it.each([
      { plan: PlanType.CLOUD_SYNC, cached: true, fresh: true },
      { plan: PlanType.NUCLEUS, cached: true, fresh: true },
      { plan: PlanType.TRIAL, cached: false, fresh: false },
      { plan: undefined, cached: true, fresh: false }
    ])("checks cached and fresh sessions for plan $plan", async ({
      plan,
      cached,
      fresh
    }) => {
      const userPlan = plan === undefined ? undefined : { plan };
      account.current.update((value: UserAccount) => ({
        ...value,
        plan: userPlan
      }));
      mocks.resolve.mockResolvedValue({ status: "cached-cloud" });

      expect(await performLoginStatusCheck(requiredPlans)).toBe(cached);
      expect(mocks.refreshPlan).not.toHaveBeenCalled();
      expect(mocks.gotoPath.mock.calls).toEqual(
        cached ? [] : [["/error/access-denied"]]
      );

      mocks.gotoPath.mockClear();
      mocks.resolve.mockResolvedValue({
        status: "authenticated",
        session: { id: "test-session", actorId: "test-user" },
        storedState: {}
      });
      mocks.refreshPlan.mockResolvedValue({ status: "resolved", plan: userPlan });

      expect(await performLoginStatusCheck(requiredPlans)).toBe(fresh);
      expect(mocks.refreshPlan).toHaveBeenCalledOnce();
      expect(mocks.gotoPath.mock.calls).toEqual(
        fresh ? [] : [["/error/access-denied"]]
      );
    });

    const plansByState: {
      state: string;
      userPlan: IUserPlan | EntitledUserPlan;
      accepted: boolean;
    }[] = [
      {
        state: "Sync with an inactive entitlement",
        userPlan: {
          plan: PlanType.CLOUD_SYNC,
          status: PlanStatus.CANCELLED,
          entitlementStatus: "inactive"
        },
        accepted: false
      },
      {
        state: "refunded Sync",
        userPlan: { plan: PlanType.CLOUD_SYNC, status: PlanStatus.REFUNDED },
        accepted: false
      },
      {
        state: "Sync with a billing error",
        userPlan: {
          plan: PlanType.CLOUD_SYNC,
          billingErrors: { message: "Test payment failed" }
        },
        accepted: false
      },
      {
        state: "cancelled Sync inside its paid period",
        userPlan: {
          plan: PlanType.CLOUD_SYNC,
          status: PlanStatus.CANCELLED,
          entitlementStatus: "active"
        },
        accepted: true
      },
      {
        state: "Nucleus with an inactive entitlement, as before",
        userPlan: {
          plan: PlanType.NUCLEUS,
          status: PlanStatus.CANCELLED,
          entitlementStatus: "inactive"
        },
        accepted: true
      }
    ];

    it.each(plansByState)(
      "decides cached and fresh access for $state",
      async ({ userPlan, accepted }) => {
        const denials = accepted ? [] : [["/error/access-denied"]];
        account.current.update((value: UserAccount) => ({
          ...value,
          plan: userPlan
        }));
        mocks.resolve.mockResolvedValue({ status: "cached-cloud" });
        expect(await performLoginStatusCheck(requiredPlans)).toBe(accepted);
        expect(mocks.gotoPath.mock.calls).toEqual(denials);

        mocks.gotoPath.mockClear();
        mocks.resolve.mockResolvedValue({
          status: "authenticated",
          session: { id: "test-session", actorId: "test-user" },
          storedState: {}
        });
        mocks.refreshPlan.mockResolvedValue({
          status: "resolved",
          plan: userPlan
        });
        expect(await performLoginStatusCheck(requiredPlans)).toBe(accepted);
        expect(mocks.refreshPlan).toHaveBeenCalledOnce();
        expect(mocks.gotoPath.mock.calls).toEqual(denials);
      }
    );
  });
});
