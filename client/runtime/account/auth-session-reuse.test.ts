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
  clearStoredCloudAuthState,
  invalidateAuthSession,
  performSessionCheck,
  resolveAuthSession
} from "./auth";
import { peformAccountApiCall } from "./network";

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
      case "/account-test":
        return new Response(null, { status: 401 });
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

describe("shared account session checks", () => {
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

  it("checks again after a 401 or when a hidden tab becomes visible", async () => {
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

    expect((await peformAccountApiCall("account-test", null)).status).toBe(401);
    await resolveAuthSession();
    expect(serveSession).toHaveBeenCalledTimes(3);
  });

  it("asks the server within the reuse window for recovery and sign-in", async () => {
    await resolveAuthSession();
    expect(await performSessionCheck()).toBe(true);
    expect(serveSession).toHaveBeenCalledTimes(2);
    expect(await accountSession.signInFromAuthFnSession({ isPreventRedirect: true })).toBe(true);
    expect(serveSession).toHaveBeenCalledTimes(3);
  });

  it("asks the server for a sign-in although another check has just been answered", async () => {
    const { get } = clientStorage;
    let hasWarmed = false;
    vi.spyOn(clientStorage, "get").mockImplementation(async (key) => {
      if (key === ClientStorageKey.REGION && !hasWarmed) {
        hasWarmed = true;
        await (await authClient({ region: "insouth" })).getSession();
      }
      return get.call(clientStorage, key);
    });
    expect(await accountSession.signInFromAuthFnSession({ isPreventRedirect: true })).toBe(true);
    expect(hasWarmed).toBe(true);
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it("reports a session request the service refuses as unavailable after one request", async () => {
    serveSession.mockImplementation(() =>
      Response.json(
        { ok: false, error: { code: "test-refused", message: "Refused" }, requestId: "test-request" },
        { status: 401 }
      )
    );
    await expect(resolveAuthSession()).resolves.toMatchObject({ status: "unavailable" });
    expect(serveSession).toHaveBeenCalledTimes(1);
  });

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

  it("checks again after signing out", async () => {
    await resolveAuthSession();
    await (await authClient()).signOut({ allSessions: false });
    await expect(resolveAuthSession()).resolves.toMatchObject({ status: "expired" });
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it("never publishes a check that a sign-out overtakes", async () => {
    const gate = waitForResponse();
    serveSession.mockReturnValueOnce(gate.pending);
    const pending = resolveAuthSession();
    await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(1));

    await accountSession.signOut({ isPreventRedirect: true });
    gate.respond(sessionResponse(firstAccount));

    await expect(pending).resolves.toMatchObject({ status: "signed-out" });
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    await expect(resolveAuthSession()).resolves.toMatchObject({ status: "signed-out" });
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it("creates a new shared client when the stored region changes", async () => {
    const original = await authClient();
    await resolveAuthSession();
    await clientStorage.set(ClientStorageKey.REGION, "useast");
    expect(await authClient()).not.toBe(original);
    await resolveAuthSession();
    expect(serveSession).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith(
      "https://account-useast.example.test/auth/session",
      expect.anything()
    );
  });

  it("drops an earlier account after an isolated sign-in, even with a check in flight", async () => {
    await resolveAuthSession();
    const oldCheck = waitForResponse();
    serveSession.mockReturnValueOnce(oldCheck.pending);
    const pending = resolveAuthSession({ fresh: true });
    await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(2));

    const isolated = await authClient({ isIsolated: true });
    const result = await isolated.exchangeSocialHandoff({ code: "test-code", verifier: "test-verifier" });
    expect(result.ok).toBe(true);
    serveSession.mockImplementation(() => sessionResponse(secondAccount));
    expect(await accountSession.signInFromAuthFnSession({
      session: result.ok ? result.data.session : undefined,
      isPreventRedirect: true
    })).toBe(true);
    oldCheck.respond(sessionResponse(firstAccount));
    await expect(pending).resolves.toMatchObject({ status: "signed-out" });
    await expect(resolveAuthSession()).resolves.toMatchObject({ session: secondAccount });
    expect(serveSession).toHaveBeenCalledTimes(3);
  });

  it("rechecks after a 401 invalidates a reused answer during its region lookup", async () => {
    serveSession.mockReturnValueOnce(sessionResponse({
      ...firstAccount,
      primaryEmail: "first@example.test"
    }));
    await (await authClient()).getSession();
    const gate = waitForResponse();
    serveRegion.mockReturnValueOnce(gate.pending);
    const checked = resolveAuthSession();
    await vi.waitFor(() => expect(serveRegion).toHaveBeenCalledTimes(1));
    expect(serveSession).toHaveBeenCalledTimes(1);

    expect((await peformAccountApiCall("account-test", null)).status).toBe(401);
    serveSession.mockReturnValueOnce(sessionResponse(null));
    gate.respond(authResponse({
      regionId: "useast",
      authority: "https://account-useast.example.test"
    }));

    await expect(checked).resolves.toMatchObject({ status: "signed-out" });
    expect(serveSession).toHaveBeenCalledTimes(2);
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    expect(await clientStorage.get(ClientStorageKey.REGION)).toBeNull();
  });

  it("checks once more for recovery when a newer regional client supersedes its check", async () => {
    const gate = waitForResponse();
    serveSession.mockReturnValueOnce(gate.pending);
    const checked = performSessionCheck();
    await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(1));

    await authClient({ region: "useast" });
    gate.respond(sessionResponse(null));

    await expect(checked).resolves.toBe(true);
    expect(serveSession).toHaveBeenCalledTimes(2);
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

describe("a region change while an account is signed in", () => {
  const originalAccount = account.get();
  const email = "first@example.test";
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

  async function loadFirstAccount(region = "insouth") {
    await clientStorage.set(ClientStorageKey.USER_INFO, { ...userInfo, region });
    account.set({
      userId: "first",
      userInfo: { ...userInfo, region },
      dataMode: UserDataMode.CLOUD,
      sessionType: UserSessionType.RETURNING
    });
  }

  /** Starts a check, runs `change` while the service holds its answer, then lets it answer. */
  async function checkDuring(change: () => Promise<unknown>, answer: typeof firstAccount | null) {
    const gate = waitForResponse();
    serveSession.mockReturnValueOnce(gate.pending);
    const checked = resolveAuthSession();
    await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(1));
    await change();
    gate.respond(sessionResponse(answer));
    return checked;
  }

  /** Stores what another tab stores as it signs in to the second account. */
  const switchInOtherTab = (region = "useast") => {
    serveSession.mockImplementation(() => sessionResponse({ ...secondAccount, regionId: region }));
    return clientStorage.set(ClientStorageKey.USER_INFO, {
      ...userInfo,
      id: secondAccount.actorId,
      email: "second@example.test",
      region
    });
  };

  const sessionRequests = () =>
    vi.mocked(fetch).mock.calls
      .map(([input]) => new URL(String(input)))
      .filter(({ pathname }) => pathname === "/auth/session")
      .map(({ hostname }) => hostname.split(".")[0].replace("account-", ""));

  const confirmOtherRegion = async () => {
    await (await authClient()).resolveRegion({ identifier: email });
    await vi.waitFor(() => expect(account.get().userInfo?.region).toBe("useast"));
    await authClient();
  };

  beforeEach(() => loadFirstAccount());

  afterEach(() => {
    account.set(originalAccount);
  });

  it("opens the FileFn uploader while an extra stored account read would be held", async () => {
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

  it.each([
    {
      name: "a sign-in form asks for another region",
      change: () => authClient({ region: "euwest" }),
      region: "insouth"
    },
    {
      name: "the region of the account is confirmed as another one",
      change: confirmOtherRegion,
      region: "useast"
    }
  ].flatMap((row) => [firstAccount, null].map((answer) => ({ ...row, answer }))))(
    "checks once more when $name and the first answer is $answer",
    async ({ change, region, answer }) => {
      await expect(checkDuring(change, answer)).resolves.toMatchObject({
        status: "authenticated",
        session: firstAccount
      });
      expect(serveSession).toHaveBeenCalledTimes(2);
      expect(fetch).toHaveBeenLastCalledWith(
        `https://account-${region}.example.test/auth/session`,
        expect.anything()
      );
      expect(await storedAccount()).toMatchObject({ id: firstAccount.actorId, region });
    }
  );

  it("checks once more when the account of the session is first loaded with another region", async () => {
    await clientStorage.remove(ClientStorageKey.USER_INFO);
    account.set(originalAccount);
    const loadAccount = async () => {
      await loadFirstAccount("useast");
      await authClient();
    };
    await expect(checkDuring(loadAccount, firstAccount)).resolves.toMatchObject({
      status: "authenticated",
      session: firstAccount
    });
    expect(serveSession).toHaveBeenCalledTimes(2);
  });

  it("keeps the account signed in at whichever step another region is asked for", async () => {
    for (let step = 0; step < 30; step += 1) {
      await clearStoredCloudAuthState();
      await loadFirstAccount();
      await authClient();
      const checked = resolveAuthSession();
      for (let tick = 0; tick < step; tick += 1) await Promise.resolve();
      await authClient({ region: "euwest" });
      expect((await checked).status, `step ${step}`).toBe("authenticated");
    }
  });

  it("ends a running check when another tab has switched to an account in another region", async () => {
    const switchAccount = async () => {
      await switchInOtherTab();
      await authClient();
    };
    await expect(checkDuring(switchAccount, firstAccount)).resolves.toMatchObject({
      status: "signed-out"
    });
    expect(serveSession).toHaveBeenCalledTimes(1);
  });

  it.each([2, 3])(
    "takes account and region from one moment when another tab switches during stored account read %i",
    async (heldRead) => {
      const { get } = clientStorage;
      const isRead = waitForResponse();
      const held = waitForResponse();
      let accountReads = 0;
      vi.spyOn(clientStorage, "get").mockImplementation(async (key) => {
        const value = await get.call(clientStorage, key);
        if (key === ClientStorageKey.USER_INFO && ++accountReads === heldRead) {
          isRead.respond(new Response());
          await held.pending;
        }
        return value;
      });
      const checked = resolveAuthSession();
      await isRead.pending;
      await switchInOtherTab();
      held.respond(new Response());

      await expect(checked).resolves.toMatchObject({
        status: "authenticated",
        session: { actorId: secondAccount.actorId }
      });
      expect(sessionRequests()).toEqual(["useast"]);
      expect(await storedAccount()).toMatchObject({ id: secondAccount.actorId, region: "useast" });
    }
  );

  it.each([
    { name: "no session", answer: null },
    { name: "the first account", answer: firstAccount }
  ])(
    "clears and stores nothing for an old check answered with $name after a switch in another tab",
    async ({ answer }) => {
      await expect(checkDuring(() => switchInOtherTab("insouth"), answer)).resolves.toMatchObject({
        status: "signed-out"
      });
      expect(serveSession).toHaveBeenCalledTimes(1);
      expect(await storedAccount()).toMatchObject({ id: secondAccount.actorId });
      expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    }
  );

  it("stores nothing for an old check when another tab switches during its region lookup", async () => {
    serveSession.mockImplementation(() => sessionResponse({ ...firstAccount, primaryEmail: email }));
    const gate = waitForResponse();
    serveRegion.mockReturnValueOnce(gate.pending);
    const checked = resolveAuthSession();
    await vi.waitFor(() => expect(serveRegion).toHaveBeenCalledTimes(1));
    await switchInOtherTab();
    gate.respond(authResponse({
      regionId: "insouth",
      authority: "https://account-insouth.example.test"
    }));
    await expect(checked).resolves.toMatchObject({ status: "signed-out" });
    expect(await clientStorage.get(ClientStorageKey.USER)).toBeNull();
    expect(await storedAccount()).toMatchObject({ id: secondAccount.actorId });
  });

  it.each([
    { name: "navigation", check: resolveAuthSession, expected: { status: "signed-out" } },
    { name: "recovery", check: performSessionCheck, expected: undefined }
  ])(
    "ends an old $name check when a call with the old region follows a switch in another tab",
    async ({ check, expected }) => {
      const gate = waitForResponse();
      serveSession.mockReturnValueOnce(gate.pending);
      const checked = check();
      await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(1));
      await switchInOtherTab();
      await authClient({ region: "insouth" });
      await authClient();
      gate.respond(sessionResponse(null));

      const result = await checked;
      if (expected) expect(result).toMatchObject(expected);
      else expect(result).toBeUndefined();
      expect(serveSession).toHaveBeenCalledTimes(1);
      expect(await storedAccount()).toMatchObject({ id: secondAccount.actorId, region: "useast" });
    }
  );

  it("ends a check when another tab switches between its two requests", async () => {
    const gate = waitForResponse();
    serveSession.mockReturnValueOnce(gate.pending);
    const checked = performSessionCheck();
    await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(1));
    invalidateAuthSession();
    const { get } = clientStorage;
    vi.spyOn(clientStorage, "get").mockImplementation(async (key) => {
      if (key === ClientStorageKey.OFFLINE_SESSION_ID) {
        vi.mocked(clientStorage.get).mockRestore();
        await switchInOtherTab();
        serveSession.mockImplementation(() => sessionResponse(null));
      }
      return get.call(clientStorage, key);
    });
    gate.respond(sessionResponse(firstAccount));
    await expect(checked).resolves.toBeUndefined();
    expect(serveSession).toHaveBeenCalledTimes(1);
    expect(await storedAccount()).toMatchObject({ id: secondAccount.actorId });
  });

  it("checks the new region for recovery when the region of the account moves", async () => {
    const gate = waitForResponse();
    serveSession.mockReturnValueOnce(gate.pending);
    const checked = performSessionCheck();
    await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(1));
    await clientStorage.set(ClientStorageKey.USER_INFO, { ...userInfo, region: "useast" });
    gate.respond(sessionResponse(null));
    await expect(checked).resolves.toBe(true);
    expect(sessionRequests()).toEqual(["insouth", "useast"]);
    expect(await storedAccount()).toMatchObject({ id: firstAccount.actorId, region: "useast" });
  });

  it.each([
    { name: "gone", answer: null, expected: false },
    { name: "live", answer: firstAccount, expected: true }
  ])(
    "decides recovery when another request gets a 401 during its check and the session is $name",
    async ({ answer, expected }) => {
      serveSession.mockImplementation(() => sessionResponse(answer));
      const gate = waitForResponse();
      serveSession.mockReturnValueOnce(gate.pending);
      const checked = performSessionCheck();
      await vi.waitFor(() => expect(serveSession).toHaveBeenCalledTimes(1));
      expect((await peformAccountApiCall("account-test", null)).status).toBe(401);
      gate.respond(sessionResponse(answer));
      await expect(checked).resolves.toBe(expected);
      expect(serveSession).toHaveBeenCalledTimes(2);
    }
  );

  it.each([
    { overtaken: 2, name: "the third answer", requests: 3, expected: "authenticated" },
    { overtaken: 5, name: "the stored session", requests: 3, expected: "cached-cloud" }
  ])(
    "keeps the account signed in with $name when $overtaken checks in a row are overtaken",
    async ({ overtaken, requests, expected }) => {
      let left = overtaken;
      serveSession.mockImplementation(() => {
        if (left > 0) {
          left -= 1;
          queueMicrotask(invalidateAuthSession);
        }
        return sessionResponse(firstAccount);
      });
      await expect(resolveAuthSession()).resolves.toMatchObject({ status: expected });
      expect(serveSession).toHaveBeenCalledTimes(requests);
      expect(await storedAccount()).toMatchObject({ id: firstAccount.actorId });
    }
  );

  it("asks the server at every path change when two regions take turns", async () => {
    for (let step = 0; step < 10; step += 1) {
      await resolveAuthSession();
      await authClient({ region: "euwest" });
    }
    expect(serveSession).toHaveBeenCalledTimes(10);
  });

  it("moves no account when its check is aborted while the stored account is read", async () => {
    serveSession.mockImplementation(() => sessionResponse({ ...firstAccount, primaryEmail: email }));
    const { get } = clientStorage;
    const held = waitForResponse();
    let heldReads = 0;
    const reads = vi.spyOn(clientStorage, "get").mockImplementation(async (key) => {
      const value = await get.call(clientStorage, key);
      const isRegionConfirmed = serveRegion.mock.calls.length > 0;
      if (key === ClientStorageKey.USER_INFO && isRegionConfirmed && heldReads < 2) {
        heldReads += 1;
        await held.pending;
      }
      return value;
    });
    const controller = new AbortController();
    await expect(resolveAuthSession({ signal: controller.signal })).resolves.toMatchObject({
      status: "authenticated"
    });
    controller.abort();
    expect(heldReads).toBe(2);
    held.respond(new Response());
    await Promise.all(reads.mock.results.map((read) => read.value));
    expect((await storedAccount()).region).toBe("insouth");
    expect(account.get().userInfo?.region).toBe("insouth");
  });

  it("leaves the loaded account alone when its check is aborted while the stored one is written", async () => {
    serveSession.mockImplementation(() => sessionResponse({ ...firstAccount, primaryEmail: email }));
    const controller = new AbortController();
    const { set } = clientStorage;
    vi.spyOn(clientStorage, "set").mockImplementation(async (key, value) => {
      const result = await set.call(clientStorage, key, value);
      if (key === ClientStorageKey.USER_INFO) controller.abort();
      return result;
    });
    await expect(resolveAuthSession({ signal: controller.signal })).resolves.toMatchObject({
      status: "signed-out"
    });
    expect((await storedAccount()).region).toBe("useast");
    expect(account.get().userInfo?.region).toBe("insouth");
  });
});
