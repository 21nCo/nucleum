import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import account from "@nucleum/client/runtime/account/account.store";
import {
  UserDataMode,
  UserSessionType,
  type UserInformation
} from "@nucleum/client/runtime/account/account.type";
import {
  authClient,
  clearStoredCloudAuthState,
  resolveAuthSession
} from "@nucleum/client/runtime/account/auth";
import { resolveAccountRegion } from "@nucleum/client/runtime/account/account-storage";
import { performLoginStatusCheck } from "@nucleum/surfaces/account/session-access";
import { sendDiagnosticReport } from "@nucleum/client/runtime/account/diagnostics-transport";
import { clientStorage } from "@nucleum/persistence/client-storage";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import { accountSession } from "@nucleum/surfaces/account/account-session";

vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { gotoPath: vi.fn() }
}));
vi.mock("@nucleum/datafn/datafn.store", () => ({
  destroyNucleumDatafn: vi.fn(async () => undefined)
}));
vi.mock("@nucleum/datafn/datafnE2ee.store", () => ({
  clearCachedDatafnE2eeState: vi.fn(async () => undefined)
}));
vi.mock("@nucleum/surfaces/account/account-upload-replay", () => ({
  abandonSessionResolution: vi.fn(),
  beginSessionResolution: vi.fn(() => ({
    signal: new AbortController().signal
  })),
  reopenSessionLifetime: vi.fn(),
  startUploadReplayForSession: vi.fn(),
  stopUploadReplayForSession: vi.fn(async () => undefined)
}));

const EMAIL = "person@example.test";
const USER_ID = "test-user";
const fetchMock = vi.fn<typeof fetch>();
const originalAccount = account.get();
let regionOfAccount = "useast";
let regionOfSession: string | undefined;
let userOfSession = USER_ID;

const userInfo = (region?: string, userId = USER_ID): UserInformation => ({
  id: `user:${userId}`,
  email: EMAIL,
  nickName: "Test person",
  joinDate: new Date(0),
  lastLogin: new Date(0),
  region
});

function signedIn(region?: string) {
  account.set({
    userId: USER_ID,
    userInfo: userInfo(region),
    dataMode: UserDataMode.CLOUD,
    sessionType: UserSessionType.RETURNING
  });
}

const send = () =>
  sendDiagnosticReport(
    {
      report: "Fake report",
      product: "nucleum",
      environment: "test",
      appVersion: "0.0.0"
    },
    USER_ID
  );

function requests() {
  return fetchMock.mock.calls.map(([input]) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    return `${url.hostname.split(".")[0]} ${url.pathname}`;
  });
}

/**
 * Answers like the account services, which share one session cookie: a session
 * check in a region without the session ends it for every region.
 */
function answer(input: Parameters<typeof fetch>[0]) {
  const { hostname, pathname } = new URL(
    String(input instanceof Request ? input.url : input)
  );
  const region = hostname.split(".")[0];
  const hasSession = !regionOfSession || regionOfSession === region;
  if (pathname.endsWith("/session") && !hasSession) regionOfSession = "none";
  const data = pathname.endsWith("/session")
    ? {
        session: hasSession
          ? {
              id: "test-session",
              actorId: `user:${userOfSession}`,
              primaryEmail: EMAIL,
              regionId: region
            }
          : null
      }
    : pathname.includes("/regions/lookup")
      ? {
          identifier: EMAIL,
          regionId: regionOfAccount,
          authority: `https://${regionOfAccount}.fake.test`,
          continueLocally: false
        }
      : { keys: [] };
  return Response.json(
    { ok: true, requestId: "test-request", data },
    { status: pathname.endsWith("/diagnostics") ? 201 : 200 }
  );
}

/** Answers every request, after the stored region has changed to `region`. */
function changeStoredRegionDuringRequests(region: string) {
  fetchMock.mockImplementation(async (input) => {
    await clientStorage.set(ClientStorageKey.REGION, region);
    return answer(input);
  });
}

/** Holds the next read of the stored account until the returned call. */
function holdStoredAccountRead() {
  const { get } = clientStorage;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const spy = vi.spyOn(clientStorage, "get").mockImplementation(async (key) => {
    const value = await get.call(clientStorage, key);
    if (key === ClientStorageKey.USER_INFO) {
      spy.mockRestore();
      await held;
    }
    return value;
  });
  return release;
}

/** Fails the next call of `method` for the stored account; says if it has. */
function failStoredAccountOnce(method: "get" | "set") {
  const original = clientStorage[method] as (
    key: ClientStorageKey,
    value?: unknown
  ) => Promise<any>;
  let hasFailed = false;
  const spy = vi
    .spyOn(clientStorage, method)
    .mockImplementation(async (key: ClientStorageKey, value?: unknown) => {
      if (key !== ClientStorageKey.USER_INFO) {
        return original.call(clientStorage, key, value);
      }
      spy.mockRestore();
      hasFailed = true;
      throw new Error("Fake storage failure");
    });
  return () => hasFailed;
}

const storedAccount = async () =>
  JSON.parse((await clientStorage.get(ClientStorageKey.USER_INFO)) ?? "null");

/** Lets the storage steps that follow a region lookup finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  regionOfAccount = "useast";
  regionOfSession = undefined;
  userOfSession = USER_ID;
  vi.stubEnv("VITE_ACCOUNT_BASE_URL_TEMPLATE", "https://{region}.fake.test");
  vi.stubEnv("VITE_ACCOUNT_COOKIE_PREFIX", "fake");
  document.cookie = "fake.csrf=fake-csrf";
  fetchMock.mockReset().mockImplementation(async (input) => answer(input));
  vi.stubGlobal("fetch", fetchMock);
  await clearStoredCloudAuthState();
  await clientStorage.set(ClientStorageKey.REGION, "useast");
  signedIn("useast");
});

afterEach(async () => {
  vi.restoreAllMocks();
  account.set(originalAccount);
  document.cookie = "fake.csrf=; max-age=0";
  await clientStorage.remove(ClientStorageKey.REGION);
  await clearStoredCloudAuthState();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(["cookie", "bearer"])(
  "a signed-in account in %s mode",
  (mode) => {
    beforeEach(async () => {
      if (mode === "cookie") return;
      vi.stubEnv("VITE_NATIVE_EMBED", "true");
      await clientStorage.set(ClientStorageKey.AUTHFN_TOKEN, "fake-token");
    });

    it("keeps every request of a send in its region", async () => {
      changeStoredRegionDuringRequests("euwest");
      expect(await send()).toBe("sent");
      expect(await send()).toBe("sent");
      expect(requests()).toEqual([
        "useast /auth/session",
        "useast /support/diagnostics",
        "useast /auth/session",
        "useast /support/diagnostics"
      ]);
    });

    it("keeps the session check and a settings request in its region", async () => {
      changeStoredRegionDuringRequests("euwest");
      expect((await (await authClient()).getSession()).ok).toBe(true);
      expect(await clientStorage.get(ClientStorageKey.REGION)).toBe("euwest");
      expect((await resolveAuthSession()).status).toBe("authenticated");
      await clientStorage.set(ClientStorageKey.REGION, "euwest");
      expect((await (await authClient()).getAccountDetails()).ok).toBe(true);
      expect(requests()).toContain("useast /auth/account");
      expect(
        requests().filter((entry) => !entry.startsWith("useast "))
      ).toEqual([]);
    });

    it("signs out in its region", async () => {
      await clientStorage.set(ClientStorageKey.REGION, "euwest");
      await accountSession.signOut({ isPreventRedirect: true });
      expect(requests()).toEqual(["useast /auth/sign-out"]);
      expect(account.get().userInfo).toBeUndefined();
    });

    it("signs out in its region when the stored account cannot be read", async () => {
      await clientStorage.set(ClientStorageKey.REGION, "euwest");
      await clientStorage.set(ClientStorageKey.USER_INFO, userInfo("useast"));
      const hasFailed = failStoredAccountOnce("get");
      await accountSession.signOut({ isPreventRedirect: true });
      expect(hasFailed()).toBe(true);
      expect(requests()).toEqual(["useast /auth/sign-out"]);
      expect(await storedAccount()).toBeNull();
      expect(await clientStorage.get(ClientStorageKey.AUTHFN_TOKEN)).toBeNull();
    });
  }
);

describe("the region without a confirmed one", () => {
  it.each([
    { stored: "euwest", expected: "euwest" },
    { stored: undefined, expected: "insouth" }
  ])("is $expected when $stored is stored", async ({ stored, expected }) => {
    signedIn();
    if (stored) await clientStorage.set(ClientStorageKey.REGION, stored);
    else await clientStorage.remove(ClientStorageKey.REGION);
    await resolveAuthSession();
    expect(requests()[0]).toBe(`${expected} /auth/session`);
  });
});

describe("a stored account without a region", () => {
  it.each([
    { name: "the loaded account", userId: USER_ID, expected: "useast" },
    { name: "another account", userId: "other-user", expected: "euwest" }
  ])("uses $expected when it is $name", async ({ userId, expected }) => {
    await clientStorage.set(ClientStorageKey.REGION, "euwest");
    await clientStorage.set(
      ClientStorageKey.USER_INFO,
      userInfo(undefined, userId)
    );
    expect(await resolveAccountRegion()).toBe(expected);
  });
});

describe("a tab whose account was switched in another tab", () => {
  beforeEach(async () => {
    regionOfAccount = regionOfSession = "euwest";
    userOfSession = "other-user";
    await clientStorage.set(ClientStorageKey.REGION, "euwest");
    await clientStorage.set(
      ClientStorageKey.USER_INFO,
      userInfo("euwest", userOfSession)
    );
  });

  it("finds the session of the new account and leaves it live", async () => {
    expect((await resolveAuthSession()).status).toBe("authenticated");
    expect(requests()[0]).toBe("euwest /auth/session");
    expect(regionOfSession).toBe("euwest");
  });

  it("sends no report and leaves the new account signed in", async () => {
    expect(await send()).toBe("failed");
    expect(requests()).toEqual(["euwest /auth/session"]);
  });

  it("signs out the new account in its region", async () => {
    await accountSession.signOut({ isPreventRedirect: true });
    expect(requests()).toEqual(["euwest /auth/sign-out"]);
  });
});

describe("a session check", () => {
  it("is expired when the account's region has no session", async () => {
    regionOfSession = "insouth";
    await clientStorage.set(ClientStorageKey.USER_INFO, userInfo("useast"));
    expect((await resolveAuthSession()).status).toBe("expired");
    expect(requests()).toEqual(["useast /auth/session"]);
  });

  it("does not let an older lookup replace the region of a live session", async () => {
    signedIn("euwest");
    regionOfAccount = regionOfSession = "euwest";
    await clientStorage.set(ClientStorageKey.USER_REGION_MAP, {
      [EMAIL]: {
        identifier: EMAIL,
        regionId: "useast",
        authority: "https://useast.fake.test",
        cachedAt: Date.now(),
        expiresAt: Date.now() + 60_000
      }
    });
    expect(await resolveAuthSession()).toMatchObject({
      status: "authenticated",
      session: { regionId: "euwest" }
    });
  });
});

describe("signing in while another account is still confirmed", () => {
  it("uses the region the caller gives", async () => {
    const client = await authClient({ region: "euwest" });
    await authClient();
    expect(client.getCurrentRegionId()).toBe("euwest");
  });

  it.each([
    {
      name: "a session sign-in with a region",
      signIn: () =>
        accountSession.signInFromAuthFnSession({ regionId: "euwest" })
    },
    {
      name: "a sign-in returning to the stored region",
      signIn: () => accountSession.signInFromAuthFnSession()
    },
    {
      name: "a sign-in with an embed token",
      signIn: () => accountSession.embedOAuthSignin("fake-token")
    }
  ])("sends $name to the new region", async ({ name, signIn }) => {
    if (!name.endsWith("with a region")) {
      await clientStorage.set(ClientStorageKey.REGION, "euwest");
    }
    await signIn();
    expect(requests()).toEqual(["euwest /auth/session"]);
  });
});

describe("a region the service reports", () => {
  it("moves the signed-in account and the stored region together", async () => {
    await clientStorage.set(ClientStorageKey.USER_INFO, userInfo("useast"));
    regionOfAccount = "euwest";
    await (await authClient()).resolveRegion({ identifier: EMAIL });
    expect(account.get().userInfo?.region).toBe("euwest");
    expect(await clientStorage.get(ClientStorageKey.REGION)).toBe("euwest");

    await accountSession.init();
    fetchMock.mockClear();
    await (await authClient()).getSession();
    expect(requests()).toEqual(["euwest /auth/session"]);
  });

  it("sends the next login check to the region the last one looked up", async () => {
    await clientStorage.set(ClientStorageKey.USER_INFO, userInfo("useast"));
    regionOfAccount = "euwest";
    regionOfSession = "useast";
    expect(await performLoginStatusCheck()).toBe(true);
    expect(regionOfSession).toBe("useast");
    expect(account.get().userInfo?.region).toBe("euwest");
    expect((await storedAccount()).region).toBe("euwest");
    expect(await clientStorage.get(ClientStorageKey.REGION)).toBe("euwest");

    fetchMock.mockClear();
    expect(await performLoginStatusCheck()).toBe(false);
    expect(requests()).toEqual(["euwest /auth/session"]);
    expect(await storedAccount()).toBeNull();
  });

  it("does not bring back an account signed out during the move", async () => {
    await clientStorage.set(ClientStorageKey.USER_INFO, userInfo("useast"));
    regionOfAccount = "euwest";
    const client = await authClient();
    const release = holdStoredAccountRead();
    await client.resolveRegion({ identifier: EMAIL });
    await accountSession.signOut({ isPreventRedirect: true });
    release();
    await settle();
    expect(await storedAccount()).toBeNull();
    expect(account.get().userInfo).toBeUndefined();
  });

  it("does not move the account once the signal has ended", async () => {
    await clientStorage.set(ClientStorageKey.USER_INFO, userInfo("useast"));
    regionOfAccount = "euwest";
    const controller = new AbortController();
    const client = await authClient({
      signal: controller.signal,
      isIsolated: true
    });
    const release = holdStoredAccountRead();
    await client.resolveRegion({ identifier: EMAIL });
    controller.abort();
    release();
    await settle();
    expect((await storedAccount()).region).toBe("useast");
    expect(account.get().userInfo?.region).toBe("useast");
  });

  it("keeps the loaded region when the stored account cannot be written", async () => {
    await clientStorage.set(ClientStorageKey.USER_INFO, userInfo("useast"));
    regionOfAccount = "euwest";
    const client = await authClient();
    const hasFailed = failStoredAccountOnce("set");
    await client.resolveRegion({ identifier: EMAIL });
    await settle();
    expect(hasFailed()).toBe(true);
    expect((await storedAccount()).region).toBe("useast");
    expect(account.get().userInfo?.region).toBe("useast");
  });

  it("does not bring back an account another tab signed out", async () => {
    regionOfAccount = "euwest";
    await clientStorage.remove(ClientStorageKey.USER_INFO);
    await (await authClient()).resolveRegion({ identifier: EMAIL });
    expect(await clientStorage.get(ClientStorageKey.USER_INFO)).toBeNull();
  });

  it("leaves the signed-in account alone when it is for another email", async () => {
    regionOfAccount = "euwest";
    await (
      await authClient()
    ).resolveRegion({ identifier: "other@example.test" });
    expect(account.get().userInfo?.region).toBe("useast");
    expect(await clientStorage.get(ClientStorageKey.REGION)).toBe("euwest");
  });
});
