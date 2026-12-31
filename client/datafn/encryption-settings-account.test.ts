import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { BaseProduct } from "@nucleum/schema/product.type";
import { authClient } from "@nucleum/client/runtime/account/auth";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import {
  datafnRuntime,
  destroyNucleumDatafn,
  initializeNucleumDatafn,
  updateNucleumDatafnConnectivity
} from "./datafn.store";
import { persistDatafnE2eeSettings } from "./datafnE2ee.store";
import {
  createDirectServer,
  openDirectDatafn,
  refuseOverRateLimit,
  signInElsewhere,
  type DirectRequest
} from "../../tests/fixtures/direct-datafn";

let server: ReturnType<typeof createDirectServer>;

const stepOf = ({ endpoint }: DirectRequest) => (endpoint === "session" ? "account" : "setting");
const steps = () => server.requests.map(stepOf);

/** Holds back the answer to the request at `position` until the returned call. */
function holdAnswer(position: number) {
  let release = () => {};
  const released = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
  server.intercept = () => (server.requests.length === position ? released : undefined);
  return release;
}

beforeEach(() => {
  server = createDirectServer();
});

afterEach(async () => {
  vi.useRealTimers();
  server.intercept = undefined;
  await destroyNucleumDatafn();
  vi.unstubAllGlobals();
});

describe("the account behind the encryption setting", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));

  it("is asked for before and after every read, with no wait between the three", async () => {
    server.intercept = () =>
      [2, 5].includes(server.requests.length) ? refuseOverRateLimit(5) : undefined;
    const opening = openDirectDatafn();
    await vi.waitFor(() => expect(steps()).toEqual(["account", "setting"]));
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(steps()).toHaveLength(5));
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await opening).mode).toBe("sync-direct");
    const whole = ["account", "setting", "account"];
    expect(steps()).toEqual(["account", "setting", ...whole, ...whole]);
  });

  it.each([1, 3])("ends the first read when request %s finds another account", async (position) => {
    server.intercept = () => {
      if (server.requests.length === position) signInElsewhere("user-two");
      return undefined;
    };
    await expect(openDirectDatafn()).rejects.toThrow("The account is not signed in");
    expect(steps()).toHaveLength(position);
    expect(get(datafnRuntime)).toBeNull();
  });

  it("opens as before when only the question who is signed in fails", async () => {
    server.intercept = ({ endpoint }) => {
      if (endpoint === "session") throw new TypeError("Failed to fetch");
      return undefined;
    };
    expect((await openDirectDatafn()).mode).toBe("sync-direct");
  });

  it("stops the start after six tries", async () => {
    server.intercept = () => refuseOverRateLimit();
    const opening = expect(openDirectDatafn()).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await vi.advanceTimersByTimeAsync(63_000);
    await opening;
    expect(steps()).toHaveLength(6);
    expect(get(datafnRuntime)).toBeNull();
  });
});

describe("signing out during the start", () => {
  const open = (isOffline = false) =>
    initializeNucleumDatafn({
      product: BaseProduct.NUCLEUM,
      account: { dataMode: UserDataMode.CLOUD, userId: "user-one" },
      dapId: "test-device",
      env: `test-${crypto.randomUUID()}`,
      isOffline,
      isOfflinabilityEnabled: true
    });

  /** Ends with a question of its own, which is answered after the late answer has arrived. */
  it.each([1, 3])("does not wait for the account in request %s, whose late answer opens nothing", async (position) => {
    signInElsewhere("user-one");
    await open(true);
    const release = holdAnswer(position);
    updateNucleumDatafnConnectivity(false).catch(() => undefined);
    await vi.waitFor(() => expect(steps()).toHaveLength(position));
    await destroyNucleumDatafn();
    release();
    await (await authClient()).getSession();
    expect(steps()).toHaveLength(position + 1);
    expect(get(datafnRuntime)).toBeNull();
  });

  it("writes no setting after a late answer", async () => {
    signInElsewhere("user-one");
    await persistDatafnE2eeSettings("user:user-one", {
      version: 1,
      enabled: true,
      recoveryRequired: "restore-remote"
    } as never);
    const release = holdAnswer(4);
    const opening = expect(open()).rejects.toThrow();
    await vi.waitFor(() => expect(steps()).toHaveLength(4));
    await destroyNucleumDatafn();
    release();
    await opening;
    expect(server.mutations()).toHaveLength(0);
    expect(get(datafnRuntime)).toBeNull();
  });
});
