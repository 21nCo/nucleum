import { DefaultHttpTransport } from "@datafn/client";
import { mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../tests/fixtures/match-media";
import EmptyStub from "../../../tests/fixtures/components/EmptyStub.svelte";
import account from "@nucleum/client/runtime/account/account.store";
import {
  UserDataMode,
  UserSessionType
} from "@nucleum/client/runtime/account/account.type";
import { clientStorage } from "@nucleum/persistence/client-storage";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import { createNucleumDatafnHttpOptions } from "@nucleum/datafn/remote-transport";
import { accountSession } from "@nucleum/surfaces/account/account-session";
import { performLoginStatusCheck } from "@nucleum/surfaces/account/session-access";
import {
  reopenSessionLifetime,
  startUploadReplayForSession,
  stopUploadReplayForSession
} from "@nucleum/surfaces/account/account-upload-replay";
import { startAccountUploadReplay } from "@nucleum/shared-state/files/filefn-client";
import { navigation } from "@nucleum/shell/navigation/navigation";
import Signup from "@nucleum/surfaces/account/authentication/Signup.svelte";
import {
  authClient,
  bootstrapNucleusAccount,
  clearStoredCloudAuthState,
  createNucleumAuthFnTransportAuth,
  performSessionCheck,
  resolveAuthSession
} from "./auth";

vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { gotoPath: vi.fn() }
}));

vi.mock("@nucleum/shared-state/product/product-presentation-host", () => ({
  requireAppLoadingView: () => EmptyStub,
  requireProductLogo: () => EmptyStub
}));

vi.mock("@nucleum/surfaces/account/authentication/AccountForm.svelte", () => ({
  default: EmptyStub
}));

vi.mock("@nucleum/shared-state/files/filefn-client", () => ({
  startAccountUploadReplay: vi.fn(),
  stopAccountUploadReplay: vi.fn(),
  endAccountUploadReplay: vi.fn()
}));

const firstAccount = { actorId: "user:first", regionId: "insouth" };
const secondAccount = { actorId: "user:second", regionId: "insouth" };
const clockStart = Date.parse("2026-12-01T00:00:00Z");

function authResponse(data: object) {
  return Response.json({ ok: true, data, requestId: "test-request" });
}

function sessionResponse(
  session: (typeof firstAccount & { primaryEmail?: string }) | null
) {
  return authResponse({ session });
}

function waitForResponse() {
  let respond!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => (respond = resolve));
  return { pending, respond };
}

const serveSession = vi.fn<(host: string) => Response | Promise<Response>>();
const serveRegion = vi.fn<() => Response | Promise<Response>>();
const serveSignOut = vi.fn<() => Response | Promise<Response>>();

beforeEach(async () => {
  vi.mocked(startAccountUploadReplay).mockClear();
  vi.mocked(navigation.gotoPath).mockClear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  await clearStoredCloudAuthState();
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  vi.setSystemTime(clockStart);
  vi.stubEnv("VITE_ACCOUNT_BASE_URL_TEMPLATE", "https://account-{region}.example.test");
  serveSession.mockReset().mockImplementation(() => sessionResponse(firstAccount));
  serveRegion.mockReset().mockImplementation(() =>
    authResponse({ regionId: "useast", authority: "https://account-useast.example.test" })
  );
  serveSignOut.mockReset().mockImplementation(() => authResponse({ signedOut: true }));
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
    const { hostname, pathname: path } = new URL(String(input));
    switch (path) {
      case "/auth/session":
        return serveSession(hostname);
      case "/auth/regions/lookup":
        return serveRegion();
      case "/auth/social/handoff/exchange":
        return authResponse({ session: secondAccount });
      case "/auth/sign-out":
        serveSession.mockImplementation(() => sessionResponse(null));
        return serveSignOut();
      case "/auth/account":
        return Response.json(
          { ok: false, error: { code: "TEST_REFUSED", message: "Refused" }, requestId: "test-request" },
          { status: 401 }
        );
      case "/auth/nucleus/bootstrap":
        return authResponse({ session: firstAccount });
      default:
        throw new Error(`Unexpected account path: ${path}`);
    }
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const email = "first@example.test";
const originalAccount = account.get();
const userInfo = {
  id: firstAccount.actorId,
  email,
  nickName: "Test person",
  joinDate: new Date(0),
  lastLogin: new Date(0),
  region: "insouth"
};

const storedAccount = async () =>
  JSON.parse((await clientStorage.get(ClientStorageKey.USER_INFO)) ?? "null");

async function loadFirstAccount() {
  await clientStorage.set(ClientStorageKey.USER_INFO, userInfo);
  account.set({
    userId: "first",
    userInfo,
    dataMode: UserDataMode.CLOUD,
    sessionType: UserSessionType.RETURNING
  });
}

/** Stores what another tab stores as it signs in to the second account. */
async function switchInOtherTab(region = "useast") {
  serveSession.mockImplementation(() => sessionResponse({ ...secondAccount, regionId: region }));
  await clientStorage.set(ClientStorageKey.USER_INFO, {
    ...userInfo,
    id: secondAccount.actorId,
    email: "second@example.test",
    region
  });
}

const refuseAccountRequest = async () => (await authClient()).getAccountDetails();

/** Starts `check`, runs `change` while the service holds its answer, then lets it answer. */
async function checkDuring<T>(
  change: () => Promise<unknown>,
  answer: typeof firstAccount | null,
  check: () => Promise<T>
) {
  const gate = waitForResponse();
  serveSession.mockReturnValueOnce(gate.pending);
  const checked = check();
  await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(1));
  await change();
  gate.respond(sessionResponse(answer));
  return checked;
}

/** Holds the region lookup of a check while `change` runs. */
async function changeDuringLookup(
  change: () => Promise<unknown>,
  options?: { fresh?: boolean },
  regionId = "insouth"
) {
  const gate = waitForResponse();
  serveRegion.mockReturnValueOnce(gate.pending);
  const checked = resolveAuthSession(options);
  await vi.waitFor(() => expect(serveRegion).toHaveBeenCalledTimes(1));
  await change();
  gate.respond(authResponse({ regionId, authority: `https://account-${regionId}.example.test` }));
  return checked;
}

/** Keeps an answer for the first account whose region the next check has to look up. */
async function keepAnswer() {
  serveRegion.mockReturnValueOnce(
    authResponse({ regionId: "insouth", authority: "https://account-insouth.example.test" })
  );
  await resolveAuthSession();
  expect(serveSession).toHaveBeenCalledTimes(1);
  await clientStorage.remove(ClientStorageKey.USER_REGION_MAP);
  await clientStorage.remove(ClientStorageKey.REGION);
  serveRegion.mockClear();
}

afterEach(() => account.set(originalAccount));

describe("the session check of a path change", () => {
  it("sends one session request for ten path changes and sends another at 60 seconds", async () => {
    for (let step = 0; step < 10; step += 1) {
      if (step > 0) vi.advanceTimersByTime(6_000);
      window.history.replaceState(null, "", `/page-${step}`);
      await expect(resolveAuthSession()).resolves.toMatchObject({
        status: "authenticated",
        session: firstAccount
      });
    }
    expect(serveSession).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(6_001);
    await expect(resolveAuthSession()).resolves.toMatchObject({ status: "authenticated" });
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it("asks again when a hidden tab becomes visible", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    await resolveAuthSession();
    document.dispatchEvent(new Event("visibilitychange"));
    await resolveAuthSession();
    expect(serveSession).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await resolveAuthSession();
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it.each([
    { name: "a refused account request", change: refuseAccountRequest },
    {
      name: "a sign-in on another client",
      change: async () =>
        (await authClient({ isIsolated: true })).exchangeSocialHandoff({
          code: "test-code",
          verifier: "test-verifier"
        })
    },
    {
      name: "an account setup",
      change: async () => {
        document.cookie = "test.csrf=test-csrf";
        const result = await bootstrapNucleusAccount("insouth");
        document.cookie = "test.csrf=; max-age=0";
        expect(result.kind).toBe("success");
      }
    },
    {
      name: "a new region of the account",
      change: () => clientStorage.set(ClientStorageKey.USER_INFO, { ...userInfo, region: "useast" })
    }
  ])("asks again after $name", async ({ change }) => {
    vi.stubEnv("VITE_ACCOUNT_COOKIE_PREFIX", "test");
    await loadFirstAccount();
    await resolveAuthSession();
    await change();
    await resolveAuthSession();
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it("asks again after signing out", async () => {
    await resolveAuthSession();
    await (await authClient()).signOut({ allSessions: false });
    await expect(resolveAuthSession()).resolves.toMatchObject({ status: "expired" });
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it("never returns the first account after another tab has switched", async () => {
    await loadFirstAccount();
    await resolveAuthSession();
    await switchInOtherTab();
    await expect(resolveAuthSession()).resolves.toMatchObject({
      session: { actorId: secondAccount.actorId }
    });
    expect(fetch).toHaveBeenLastCalledWith(
      "https://account-useast.example.test/auth/session",
      expect.anything()
    );
  });

  it.each([
    { name: "no session", answer: null },
    { name: "the first account", answer: firstAccount }
  ])("asks for the new account when a check overtaken by a switch finds $name", async ({ answer }) => {
    await loadFirstAccount();
    await expect(
      checkDuring(switchInOtherTab, answer, resolveAuthSession)
    ).resolves.toMatchObject({
      status: "authenticated",
      session: { actorId: secondAccount.actorId }
    });
    expect(await storedAccount()).toMatchObject({ id: secondAccount.actorId, region: "useast" });
  });

  it("asks once more when another request is refused during the check", async () => {
    await expect(
      checkDuring(refuseAccountRequest, firstAccount, resolveAuthSession)
    ).resolves.toMatchObject({ status: "authenticated" });
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it("reports a session request the service refuses as unavailable after one request", async () => {
    serveSession.mockImplementation(() =>
      Response.json(
        { ok: false, error: { code: "TEST_REFUSED", message: "Refused" }, requestId: "test-request" },
        { status: 401 }
      )
    );
    await expect(resolveAuthSession()).resolves.toMatchObject({ status: "unavailable" });
    expect(serveSession).toHaveBeenCalledTimes(1);
  });

  it("lets one caller abort while another still receives the shared answer", async () => {
    const gate = waitForResponse();
    serveSession.mockReturnValueOnce(gate.pending);
    const controller = new AbortController();
    const checked = resolveAuthSession({ signal: controller.signal });
    const other = resolveAuthSession();
    await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(checked).resolves.toMatchObject({ status: "signed-out" });
    gate.respond(sessionResponse(firstAccount));
    await expect(other).resolves.toMatchObject({ session: firstAccount });
    expect(serveSession).toHaveBeenCalledTimes(1);
  });

  it("stores no region from a lookup that finishes after the caller aborts", async () => {
    const withEmail = {
      ...firstAccount,
      primaryEmail: "first@example.test"
    };
    serveSession.mockReturnValueOnce(sessionResponse(withEmail));
    const gate = waitForResponse();
    serveRegion.mockReturnValueOnce(gate.pending);
    const controller = new AbortController();
    const checked = resolveAuthSession({ signal: controller.signal });
    await vi.waitFor(() => expect(serveRegion).toHaveBeenCalledTimes(1));
    controller.abort();
    gate.respond(authResponse({
      regionId: "useast",
      authority: "https://account-useast.example.test"
    }));
    await expect(checked).resolves.toMatchObject({ status: "signed-out" });
    expect(await clientStorage.get(ClientStorageKey.REGION)).toBeNull();
    expect(await clientStorage.get(ClientStorageKey.USER_REGION_MAP)).toBeNull();
  });
});

describe("a path check for a session ended elsewhere", () => {
  beforeEach(async () => {
    await loadFirstAccount();
    await clientStorage.set(ClientStorageKey.USER, firstAccount);
    vi.stubEnv("VITE_ACCOUNT_COOKIE_PREFIX", "test");
    document.cookie = "test.csrf=test-csrf";
    serveSession.mockRejectedValue(new TypeError("Test session request failed"));
  });

  afterEach(() => {
    document.cookie = "test.csrf=; max-age=0";
  });

  it("signs out after one request when the answer clears its cookie", async () => {
    const clearCookie = async () => {
      document.cookie = "test.csrf=; max-age=0";
    };
    await expect(checkDuring(clearCookie, null, performLoginStatusCheck)).resolves.toBe(false);
    expect(serveSession).toHaveBeenCalledTimes(1);
    expect(account.get().dataMode).toBe(UserDataMode.NONE);
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    expect(await storedAccount()).toBeNull();
  });

  it("starts over when another cookie appears before the answer is used", async () => {
    const replaceCookie = async () => {
      document.cookie = "test.csrf=; max-age=0";
      document.cookie = "test.csrf=test-replacement";
    };
    await expect(checkDuring(replaceCookie, null, resolveAuthSession)).resolves.toMatchObject({
      status: "cached-cloud"
    });
    expect(serveSession).toHaveBeenCalledTimes(2);
    expect(await clientStorage.get(ClientStorageKey.USER)).toContain(firstAccount.actorId);
    expect(await storedAccount()).toMatchObject({ id: firstAccount.actorId });
  });
});

describe("a check whose stored account ends during its region lookup", () => {
  beforeEach(async () => {
    await loadFirstAccount();
    serveSession.mockImplementation(() => sessionResponse({ ...firstAccount, primaryEmail: email }));
  });

  it.each([
    {
      name: "a recovery check clears it",
      end: async () => {
        serveSession.mockImplementation(() => sessionResponse(null));
        expect(await performSessionCheck()).toBe(false);
      }
    },
    { name: "another tab signs out", end: async () => window.localStorage.clear() },
    { name: "this tab signs out", end: () => accountSession.signOut({ isPreventRedirect: true }) }
  ])("stores no session and is signed out when $name", async ({ end }) => {
    await expect(changeDuringLookup(end)).resolves.toMatchObject({ status: "signed-out" });
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    expect(await storedAccount()).toBeNull();
  });

  it("finds the account that has signed in since", async () => {
    await expect(changeDuringLookup(switchInOtherTab)).resolves.toMatchObject({
      status: "authenticated",
      session: { actorId: secondAccount.actorId }
    });
    expect(await clientStorage.get(ClientStorageKey.USER)).toContain(secondAccount.actorId);
  });

  it("asks in the region of an account that another tab stored without one", async () => {
    serveRegion.mockImplementation(() =>
      authResponse({ regionId: "euwest", authority: "https://account-euwest.example.test" })
    );
    const switchWithoutRegion = async () => {
      serveSession.mockImplementation((host) =>
        sessionResponse(host.startsWith("account-useast.") ? secondAccount : null)
      );
      const { region: _, ...withoutRegion } = userInfo;
      await clientStorage.set(ClientStorageKey.REGION, "useast");
      await clientStorage.set(ClientStorageKey.USER_INFO, {
        ...withoutRegion,
        id: secondAccount.actorId,
        email: "second@example.test"
      });
    };
    await expect(changeDuringLookup(switchWithoutRegion, {}, "euwest")).resolves.toMatchObject({
      status: "authenticated",
      session: { actorId: secondAccount.actorId }
    });
    expect(await storedAccount()).toMatchObject({ id: secondAccount.actorId });
    expect(await clientStorage.get(ClientStorageKey.REGION)).toBe("useast");
  });

  it("opens the offline session that another tab has started", async () => {
    const startOffline = async () => {
      await clientStorage.remove(ClientStorageKey.USER);
      await clientStorage.remove(ClientStorageKey.USER_INFO);
      await clientStorage.set(ClientStorageKey.OFFLINE_SESSION_ID, "test-offline");
    };
    await expect(changeDuringLookup(startOffline)).resolves.toMatchObject({ status: "offline-only" });
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    expect(serveSession).toHaveBeenCalledTimes(1);
  });
});

describe("a check that always asks and waits for its region lookup", () => {
  beforeEach(async () => {
    await loadFirstAccount();
    serveSession.mockImplementation(() => sessionResponse({ ...firstAccount, primaryEmail: email }));
  });

  it.each([
    {
      name: "a newer check clears the account",
      change: async () => {
        serveSession.mockImplementation(() => sessionResponse(null));
        expect(await performSessionCheck()).toBe(false);
      },
      storedId: undefined,
      requests: 2
    },
    {
      name: "another tab signs out",
      change: async () => window.localStorage.clear(),
      storedId: undefined,
      requests: 1
    },
    {
      name: "another tab switches",
      change: () => switchInOtherTab(),
      storedId: secondAccount.actorId,
      requests: 1
    }
  ])("stores nothing and ends without a result when $name", async ({ change, storedId, requests }) => {
    await expect(changeDuringLookup(change, { fresh: true })).resolves.toMatchObject({
      status: "unavailable"
    });
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    expect(await clientStorage.get(ClientStorageKey.REGION)).toBeNull();
    expect((await storedAccount())?.id).toBe(storedId);
    expect(serveSession).toHaveBeenCalledTimes(requests);
  });

  it("stores the session when its own account is stored meanwhile", async () => {
    await clientStorage.remove(ClientStorageKey.USER_INFO);
    await expect(changeDuringLookup(loadFirstAccount, { fresh: true })).resolves.toMatchObject({
      status: "authenticated"
    });
    expect(await clientStorage.get(ClientStorageKey.USER)).toContain(firstAccount.actorId);
  });

  it("does not report a bearer session as expired after a switch in another tab", async () => {
    vi.stubEnv("VITE_NATIVE_EMBED", "true");
    await clientStorage.set(ClientStorageKey.AUTHFN_TOKEN, "test-first-token");
    const gate = waitForResponse();
    serveRegion.mockReturnValueOnce(gate.pending);
    const checked = accountSession.checkIfSessionExpired();
    await vi.waitFor(() => expect(serveRegion).toHaveBeenCalledTimes(1));
    await clientStorage.set(ClientStorageKey.AUTHFN_TOKEN, "test-second-token");
    await switchInOtherTab("insouth");
    gate.respond(
      authResponse({ regionId: "insouth", authority: "https://account-insouth.example.test" })
    );
    await expect(checked).resolves.toBe(false);
    expect(await clientStorage.get(ClientStorageKey.AUTHFN_TOKEN)).toBe("test-second-token");
  });
});

describe("a kept answer that waits for its region lookup", () => {
  beforeEach(async () => {
    await loadFirstAccount();
    serveSession.mockImplementation(() => sessionResponse({ ...firstAccount, primaryEmail: email }));
    await keepAnswer();
  });

  it("is not stored when a check that asked earlier finds no session", async () => {
    const gate = waitForResponse();
    serveSession.mockReturnValueOnce(gate.pending);
    const older = performSessionCheck();
    await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(2));
    const clearAccount = async () => {
      gate.respond(sessionResponse(null));
      expect(await older).toBe(false);
    };
    await expect(changeDuringLookup(clearAccount)).resolves.toMatchObject({ status: "signed-out" });
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it.each([
    { name: "an account request", refuse: refuseAccountRequest },
    {
      name: "a request of another transport",
      refuse: async () =>
        (await createNucleumAuthFnTransportAuth()).onUnauthorized?.({ status: 401 } as never)
    }
  ])("is not stored when $name is refused", async ({ refuse }) => {
    const endSession = async () => {
      serveSession.mockImplementation(() => sessionResponse(null));
      await refuse();
    };
    await expect(changeDuringLookup(endSession)).resolves.toMatchObject({ status: "expired" });
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      name: "another tab moves the account to a new region",
      change: () => clientStorage.set(ClientStorageKey.USER_INFO, { ...userInfo, region: "useast" }),
      expected: { status: "authenticated", actorId: firstAccount.actorId, requests: 1 }
    },
    {
      name: "another tab signs out",
      change: async () => window.localStorage.clear(),
      expected: { status: "signed-out", actorId: undefined, requests: 1 }
    },
    {
      name: "another tab switches",
      change: () => switchInOtherTab(),
      expected: { status: "authenticated", actorId: secondAccount.actorId, requests: 2 }
    }
  ])("sends $expected.requests session requests when $name", async ({ change, expected }) => {
    const changeAfterReuse = async () => {
      expect(serveSession).toHaveBeenCalledTimes(1);
      await change();
    };
    await expect(changeDuringLookup(changeAfterReuse)).resolves.toMatchObject({
      status: expected.status
    });
    const stored = JSON.parse((await clientStorage.get(ClientStorageKey.USER)) ?? "null");
    expect(stored?.actorId).toBe(expected.actorId);
    expect(serveSession).toHaveBeenCalledTimes(expected.requests);
  });

  it("is not used while a sign-out waits for its answer", async () => {
    const gate = waitForResponse();
    serveSignOut.mockReturnValueOnce(gate.pending);
    const signingOut = (await authClient()).signOut({ allSessions: false });
    await vi.waitFor(() => expect(serveSignOut).toHaveBeenCalledTimes(1));
    await expect(resolveAuthSession()).resolves.toMatchObject({ status: "expired" });
    expect(serveSession).toHaveBeenCalledTimes(2);
    gate.respond(authResponse({ signedOut: true }));
    await signingOut;
  });
});

describe("checks of which one finds no session", () => {
  beforeEach(loadFirstAccount);

  /** Starts checks one after another; their session requests stay open until each is answered. */
  async function startChecks(...options: { fresh: boolean }[]) {
    const checks = [];
    for (const [index, option] of options.entries()) {
      const gate = waitForResponse();
      serveSession.mockReturnValueOnce(gate.pending);
      const check = resolveAuthSession(option);
      await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(index + 1));
      checks.push({
        check,
        answer: (session: typeof firstAccount | null) => gate.respond(sessionResponse(session))
      });
    }
    return checks;
  }

  it("keeps the live answer of a check that always asks and asked after the one that cleared the account", async () => {
    const [older, newer] = await startChecks({ fresh: true }, { fresh: true });
    older.answer(null);
    await expect(older.check).resolves.toMatchObject({ status: "expired" });
    newer.answer(firstAccount);
    await expect(newer.check).resolves.toMatchObject({
      status: "authenticated",
      session: firstAccount
    });
    expect(await clientStorage.get(ClientStorageKey.USER)).toContain(firstAccount.actorId);
  });

  it.each([
    { name: "a newer check", order: ["path change", "clearing"] },
    { name: "an older check", order: ["clearing", "path change"] },
    { name: "an older and a newer check", order: ["clearing", "path change", "clearing"] }
  ])("signs a path change out without another request when $name cleared the account", async ({ order }) => {
    const checks = await startChecks(...order.map((name) => ({ fresh: name === "clearing" })));
    for (const [index, { check, answer }] of checks.entries()) {
      if (order[index] !== "clearing") continue;
      answer(null);
      await check;
    }
    const pathChange = checks[order.indexOf("path change")];
    pathChange.answer(firstAccount);
    await expect(pathChange.check).resolves.toMatchObject({ status: "signed-out" });
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    expect(serveSession).toHaveBeenCalledTimes(order.length);
  });

  it("stores no session after a sign-out in another tab that an older check then confirms", async () => {
    const [older, newer] = await startChecks({ fresh: true }, { fresh: false });
    window.localStorage.clear();
    older.answer(null);
    await older.check;
    newer.answer(firstAccount);
    await expect(newer.check).resolves.toMatchObject({ status: "signed-out" });
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
  });
});

/** Holds the second response after a change overtakes the first request. */
async function holdSecondRequest<T>(
  run: () => Promise<T>,
  overtake: () => Promise<unknown> = refuseAccountRequest
) {
  const first = waitForResponse();
  const second = waitForResponse();
  serveSession.mockReturnValueOnce(first.pending).mockReturnValueOnce(second.pending);
  const check = run();
  await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(1));
  await overtake();
  first.respond(sessionResponse(firstAccount));
  await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(2));
  return { check, second };
}

describe("a path change that starts over", () => {
  it.each([
    { name: "the first account", answer: firstAccount },
    { name: "no session", answer: null }
  ])("asks a third time for the account stored while the second request returns $name", async ({ answer }) => {
    await loadFirstAccount();
    const { check, second } = await holdSecondRequest(resolveAuthSession);
    await switchInOtherTab("insouth");
    await clientStorage.set(ClientStorageKey.USER, secondAccount);
    second.respond(sessionResponse(answer));

    await expect(check).resolves.toMatchObject({
      status: "authenticated",
      session: secondAccount
    });
    expect(await storedAccount()).toMatchObject({ id: secondAccount.actorId });
    expect(await clientStorage.get(ClientStorageKey.USER)).toContain(secondAccount.actorId);
    expect(serveSession).toHaveBeenCalledTimes(3);
  });
});

describe("overtaken path checks", () => {
  it("accepts the same sign-in in both path checks after the tab becomes visible", async () => {
    vi.stubEnv("VITE_ACCOUNT_COOKIE_PREFIX", "test");
    document.cookie = "test.csrf=test-csrf";
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const first = waitForResponse();
    const olderRetry = waitForResponse();
    const newerRetry = waitForResponse();
    serveSession.mockReturnValueOnce(first.pending)
      .mockReturnValueOnce(olderRetry.pending).mockReturnValueOnce(newerRetry.pending);
    try {
      const older = resolveAuthSession();
      window.history.replaceState(null, "", "/library");
      const newer = resolveAuthSession();
      await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(1));
      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      first.respond(sessionResponse(firstAccount));
      await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(3));
      olderRetry.respond(sessionResponse(firstAccount));
      await expect(older).resolves.toMatchObject({ status: "authenticated", session: firstAccount });
      newerRetry.respond(sessionResponse(firstAccount));
      await expect(newer).resolves.toMatchObject({ status: "authenticated", session: firstAccount });
    } finally {
      document.cookie = "test.csrf=; max-age=0";
    }
  });

  it("keeps the account when the second response finds no session in its old region", async () => {
    await loadFirstAccount();
    const { check, second } = await holdSecondRequest(resolveAuthSession);
    const moved = { ...firstAccount, regionId: "useast" };
    await clientStorage.set(ClientStorageKey.USER_INFO, { ...userInfo, region: moved.regionId });
    serveSession.mockImplementation((host) =>
      sessionResponse(host.startsWith("account-useast.") ? moved : null)
    );
    second.respond(sessionResponse(null));

    await expect(check).resolves.toMatchObject({ status: "authenticated", session: moved });
    expect(await storedAccount()).toMatchObject({ id: firstAccount.actorId, region: moved.regionId });
    expect(serveSession.mock.calls.map(([host]) => host)).toEqual([
      "account-insouth.example.test", "account-insouth.example.test", "account-useast.example.test"
    ]);
  });

  it("signs out when the second response body fails after another tab signs out", async () => {
    await loadFirstAccount();
    const { check, second } = await holdSecondRequest(resolveAuthSession);
    const body = waitForResponse();
    const response = sessionResponse(firstAccount);
    const readBody = vi.spyOn(response, "text").mockImplementation(async () => {
      await body.pending;
      throw new TypeError("Test session response body failed");
    });
    second.respond(response);
    await vi.waitFor(() => expect(readBody).toHaveBeenCalledTimes(1));
    window.localStorage.clear();
    body.respond(new Response());

    await expect(check).resolves.toMatchObject({
      status: "signed-out", storedState: { hasStoredCloudIdentity: false }
    });
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      surface: "path layout",
      run: () => resolveAuthSession(),
      result: { status: "authenticated", session: secondAccount }
    },
    { surface: "page guard", run: () => performLoginStatusCheck(), result: true }
  ])("uses the newly signed-in account in the $surface", async ({ run, result }) => {
    await loadFirstAccount();
    const { check, second } = await holdSecondRequest<unknown>(run);
    await switchInOtherTab("insouth");
    second.respond(sessionResponse(firstAccount));

    try {
      if (typeof result === "boolean") {
        expect(await check).toBe(result);
        expect(account.get()?.userId).toBe("second");
      } else {
        expect(await check).toMatchObject(result);
      }
      expect(navigation.gotoPath).not.toHaveBeenCalled();
      expect(await clientStorage.get(ClientStorageKey.USER)).toContain(secondAccount.actorId);
      expect(serveSession).toHaveBeenCalledTimes(3);
    } finally {
      await stopUploadReplayForSession();
      reopenSessionLifetime();
    }
  });

  it("reports the account stored after three overtaken requests", async () => {
    await loadFirstAccount();
    const { check, second } = await holdSecondRequest(resolveAuthSession, switchInOtherTab);
    const thirdAccount = { ...firstAccount, actorId: "user:third", regionId: "euwest" };
    await loadFirstAccount();
    serveSession.mockImplementationOnce(async () => {
      await clientStorage.set(ClientStorageKey.USER_INFO, {
        ...userInfo, id: thirdAccount.actorId, region: thirdAccount.regionId
      });
      return sessionResponse(firstAccount);
    });
    second.respond(sessionResponse(secondAccount));

    await expect(check).resolves.toMatchObject({
      status: "unavailable", storedState: { hasStoredCloudIdentity: true }
    });
    expect(await storedAccount()).toMatchObject({ id: thirdAccount.actorId, region: thirdAccount.regionId });
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    expect(serveSession).toHaveBeenCalledTimes(3);
  });
});

describe("session answers during account requests", () => {
  it.each([
    { outcome: "pending success", fails: false, expected: "expired" },
    { outcome: "pending failure", fails: true, expected: "authenticated" }
  ])("asks for each path change during sign-out with $outcome", async ({ fails, expected }) => {
    await loadFirstAccount();
    await resolveAuthSession();
    const gate = waitForResponse();
    serveSignOut.mockImplementationOnce(async () => {
      const response = await gate.pending;
      if (fails) throw new TypeError("Test sign-out request failed");
      return response;
    });
    const signingOut = (await authClient()).signOut({ allSessions: false });
    await vi.waitFor(() => expect(serveSignOut).toHaveBeenCalledTimes(1));
    try {
      serveSession.mockImplementation(() => sessionResponse(firstAccount));
      await expect(resolveAuthSession()).resolves.toMatchObject({ status: "authenticated" });

      if (!fails) serveSession.mockImplementation(() => sessionResponse(null));
      await expect(resolveAuthSession()).resolves.toMatchObject({ status: expected });
      expect(serveSession).toHaveBeenCalledTimes(3);
    } finally {
      gate.respond(authResponse({ signedOut: true }));
      await signingOut;
    }
    if (fails) {
      await resolveAuthSession();
      await resolveAuthSession();
      expect(serveSession).toHaveBeenCalledTimes(4);
    }
  });

  it("drops the kept session before DataFn reads a 401 response body", async () => {
    await loadFirstAccount();
    await resolveAuthSession();
    const refused = Response.json(
      { ok: false, error: { code: "TEST_REFUSED", message: "Refused" } },
      { status: 401 }
    );
    const body = waitForResponse();
    const readResponse = vi.spyOn(refused, "json").mockImplementation(async () =>
      (await body.pending).json()
    );
    vi.mocked(fetch).mockResolvedValueOnce(refused);
    const transport = new DefaultHttpTransport(
      "https://account-insouth.example.test/datafn",
      await createNucleumDatafnHttpOptions()
    );
    const query = transport.query({});
    try {
      await vi.waitFor(() => expect(readResponse).toHaveBeenCalledTimes(1));
      serveSession.mockImplementation(() => sessionResponse(null));
      await expect(resolveAuthSession()).resolves.toMatchObject({ status: "expired" });
      expect(serveSession).toHaveBeenCalledTimes(2);
    } finally {
      body.respond(Response.json({ ok: false, error: { code: "TEST_REFUSED", message: "Refused" } }));
      await query;
    }
  });
});

describe("the checks that always ask", () => {
  it("checks the server when the signup page mounts within the reuse window", async () => {
    await resolveAuthSession();
    const signup = mount(Signup, { target: document.body });
    try {
      await vi.waitFor(() => expect(navigation.gotoPath).toHaveBeenCalledWith("/"));
      expect(serveSession).toHaveBeenCalledTimes(2);
    } finally {
      await unmount(signup);
    }
  });

  it("checks the server before replaying uploads after reconnecting", async () => {
    const { storedState } = await resolveAuthSession();
    try {
      startUploadReplayForSession({ status: "cached-cloud", storedState });
      await vi.waitFor(() => expect(startAccountUploadReplay).toHaveBeenCalledTimes(1));
      window.dispatchEvent(new Event("online"));
      await vi.waitFor(() =>
        expect(startAccountUploadReplay).toHaveBeenLastCalledWith({
          userId: "first",
          region: "insouth"
        })
      );
      expect(serveSession).toHaveBeenCalledTimes(2);
    } finally {
      await stopUploadReplayForSession();
      reopenSessionLifetime();
    }
  });

  it("asks for recovery and sign-in within the reuse window", async () => {
    await resolveAuthSession();
    expect(await performSessionCheck()).toBe(true);
    expect(serveSession).toHaveBeenCalledTimes(2);
    expect(await accountSession.signInFromAuthFnSession({ isPreventRedirect: true })).toBe(true);
    expect(serveSession).toHaveBeenCalledTimes(3);
  });

  it("asks for every session read of the client that forms and requests share", async () => {
    const client = await authClient();
    await client.getSession();
    await client.getSession();
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it("asks at every check of a bearer session and keeps an account signed in meanwhile", async () => {
    vi.stubEnv("VITE_NATIVE_EMBED", "true");
    await loadFirstAccount();
    await clientStorage.set(ClientStorageKey.AUTHFN_TOKEN, "test-first-token");
    const signInSecond = async () => {
      await clientStorage.set(ClientStorageKey.AUTHFN_TOKEN, "test-second-token");
      await switchInOtherTab("insouth");
    };
    await expect(
      checkDuring(signInSecond, firstAccount, accountSession.checkIfSessionExpired)
    ).resolves.toBe(false);
    expect(await clientStorage.get(ClientStorageKey.AUTHFN_TOKEN)).toBe("test-second-token");
    const asked = serveSession.mock.calls.length;
    await resolveAuthSession();
    await resolveAuthSession();
    expect(serveSession).toHaveBeenCalledTimes(asked + 2);
  });

  it("opens the FileFn uploader while an extra stored account read would be held", async () => {
    await loadFirstAccount();
    const { captureFileQueueUploader } = await vi.importActual<
      typeof import("@nucleum/shared-state/files/filefn-client")
    >("@nucleum/shared-state/files/filefn-client");
    const extraRead = waitForResponse();
    const releaseRead = waitForResponse();
    const { get } = clientStorage;
    let accountReads = 0;
    vi.spyOn(clientStorage, "get").mockImplementation(async (key) => {
      if (key === ClientStorageKey.USER_INFO && ++accountReads > 1) {
        extraRead.respond(new Response());
        await releaseRead.pending;
      }
      return get.call(clientStorage, key);
    });

    const opening = captureFileQueueUploader();
    try {
      await expect(Promise.race([opening, extraRead.pending])).resolves.toMatchObject({
        userId: "first",
        baseUrl: "https://account-insouth.example.test/files"
      });
    } finally {
      releaseRead.respond(new Response());
      await opening;
    }
  });
});
