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
import { accountSession } from "@nucleum/surfaces/account/account-session";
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

const serveSession = vi.fn<() => Response | Promise<Response>>();
const serveRegion = vi.fn<() => Response | Promise<Response>>();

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
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
    const path = new URL(String(input)).pathname;
    switch (path) {
      case "/auth/session":
        return serveSession();
      case "/auth/regions/lookup":
        return serveRegion();
      case "/auth/social/handoff/exchange":
        return authResponse({ session: secondAccount });
      case "/auth/sign-out":
        serveSession.mockImplementation(() => sessionResponse(null));
        return authResponse({ signedOut: true });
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
  ].flatMap((row) => [false, true].map((fresh) => ({ ...row, fresh }))))(
    "stores no session and is signed out when $name (fresh: $fresh)",
    async ({ end, fresh }) => {
      await expect(changeDuringLookup(end, { fresh })).resolves.toMatchObject({ status: "signed-out" });
      expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
      expect(await storedAccount()).toBeNull();
    }
  );

  it("finds the account that has signed in since", async () => {
    await expect(changeDuringLookup(switchInOtherTab)).resolves.toMatchObject({
      status: "authenticated",
      session: { actorId: secondAccount.actorId }
    });
    expect(await clientStorage.get(ClientStorageKey.USER)).toContain(secondAccount.actorId);
  });

  it.each([
    {
      name: "another tab moves the account to a new region",
      change: () => clientStorage.set(ClientStorageKey.USER_INFO, { ...userInfo, region: "useast" })
    },
    { name: "another tab signs out", change: async () => window.localStorage.clear() },
    { name: "another tab switches", change: () => switchInOtherTab() }
  ])("stores with a reused answer what a new check stores when $name", async ({ change }) => {
    const run = async (isReused: boolean) => {
      window.localStorage.clear();
      await clearStoredCloudAuthState();
      await loadFirstAccount();
      serveSession.mockClear().mockImplementation(() =>
        sessionResponse({ ...firstAccount, primaryEmail: email })
      );
      if (isReused) {
        serveRegion.mockReturnValueOnce(
          authResponse({ regionId: "insouth", authority: "https://account-insouth.example.test" })
        );
        await resolveAuthSession();
        await clientStorage.remove(ClientStorageKey.USER_REGION_MAP);
        await clientStorage.remove(ClientStorageKey.REGION);
      }
      serveRegion.mockClear();
      const changeAtStart = async () => {
        await change();
        vi.setSystemTime(clockStart);
      };
      await changeDuringLookup(changeAtStart, { fresh: !isReused });
      return { ...window.localStorage };
    };
    const stored = await run(false);
    expect(await run(true)).toEqual(stored);
  });
});

describe("two checks of which one finds no session", () => {
  beforeEach(loadFirstAccount);

  /** Starts two checks whose session requests stay open until the test answers each of them. */
  async function startTwoChecks(older: { fresh: boolean }, newer: { fresh: boolean }) {
    const gates = [waitForResponse(), waitForResponse()];
    serveSession.mockReturnValueOnce(gates[0].pending).mockReturnValueOnce(gates[1].pending);
    const olderCheck = resolveAuthSession(older);
    await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(1));
    const newerCheck = resolveAuthSession(newer);
    await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(2));
    return {
      olderCheck,
      newerCheck,
      answerOlder: (session: typeof firstAccount | null) => gates[0].respond(sessionResponse(session)),
      answerNewer: (session: typeof firstAccount | null) => gates[1].respond(sessionResponse(session))
    };
  }

  it.each([
    { name: "a path change", newer: { fresh: false } },
    { name: "a check that always asks", newer: { fresh: true } }
  ])("keeps the live answer of $name that asked after the one that cleared the account", async ({ newer }) => {
    const checks = await startTwoChecks({ fresh: true }, newer);
    checks.answerOlder(null);
    await expect(checks.olderCheck).resolves.toMatchObject({ status: "expired" });
    checks.answerNewer(firstAccount);
    await expect(checks.newerCheck).resolves.toMatchObject({
      status: "authenticated",
      session: firstAccount
    });
    expect(await clientStorage.get(ClientStorageKey.USER)).toContain(firstAccount.actorId);
  });

  it.each([
    { name: "a path change", older: { fresh: false } },
    { name: "a check that always asks", older: { fresh: true } }
  ])("signs $name out without another request when a newer check cleared the account", async ({ older }) => {
    const checks = await startTwoChecks(older, { fresh: true });
    checks.answerNewer(null);
    await expect(checks.newerCheck).resolves.toMatchObject({ status: "expired" });
    checks.answerOlder(firstAccount);
    await expect(checks.olderCheck).resolves.toMatchObject({ status: "signed-out" });
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it("stores no session after a sign-out in another tab that an older check then confirms", async () => {
    const checks = await startTwoChecks({ fresh: true }, { fresh: true });
    window.localStorage.clear();
    checks.answerOlder(null);
    await checks.olderCheck;
    checks.answerNewer(firstAccount);
    await expect(checks.newerCheck).resolves.toMatchObject({ status: "signed-out" });
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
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
