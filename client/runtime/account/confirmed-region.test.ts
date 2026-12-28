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
  beginSessionResolution: vi.fn(),
  reopenSessionLifetime: vi.fn(),
  startUploadReplayForSession: vi.fn(),
  stopUploadReplayForSession: vi.fn(async () => undefined)
}));

const EMAIL = "person@example.test";
const USER_ID = "test-user";
const fetchMock = vi.fn<typeof fetch>();
const originalAccount = account.get();
let regionOfAccount = "useast";

const userInfo = (region?: string): UserInformation => ({
  id: `user:${USER_ID}`,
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

function requests() {
  return fetchMock.mock.calls.map(([input]) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    return `${url.hostname.split(".")[0]} ${url.pathname}`;
  });
}

function answer(input: Parameters<typeof fetch>[0]) {
  const { pathname } = new URL(
    String(input instanceof Request ? input.url : input)
  );
  const data = pathname.endsWith("/session")
    ? {
        session: {
          id: "test-session",
          actorId: `user:${USER_ID}`,
          primaryEmail: EMAIL,
          regionId: regionOfAccount
        }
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

beforeEach(async () => {
  regionOfAccount = "useast";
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
  account.set(originalAccount);
  document.cookie = "fake.csrf=; max-age=0";
  await clientStorage.remove(ClientStorageKey.REGION);
  await clearStoredCloudAuthState();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(["cookie", "bearer"])("a signed-in account in %s mode", (mode) => {
  beforeEach(async () => {
    if (mode === "cookie") return;
    vi.stubEnv("VITE_NATIVE_EMBED", "true");
    await clientStorage.set(ClientStorageKey.AUTHFN_TOKEN, "fake-token");
  });

  it("keeps every request of a send in its region", async () => {
    changeStoredRegionDuringRequests("euwest");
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
    expect(requests().filter((entry) => !entry.startsWith("useast "))).toEqual(
      []
    );
  });

  it("signs out in its region", async () => {
    await clientStorage.set(ClientStorageKey.REGION, "euwest");
    await accountSession.signOut({ isPreventRedirect: true });
    expect(requests()).toEqual(["useast /auth/sign-out"]);
    expect(account.get().userInfo).toBeUndefined();
  });
});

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

describe("signing in while another account is still confirmed", () => {
  it("uses the region the caller gives", async () => {
    const client = await authClient({ region: "euwest" });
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

  it("leaves the signed-in account alone when it is for another email", async () => {
    regionOfAccount = "euwest";
    await (
      await authClient()
    ).resolveRegion({ identifier: "other@example.test" });
    expect(account.get().userInfo?.region).toBe("useast");
    expect(await clientStorage.get(ClientStorageKey.REGION)).toBe("euwest");
  });
});
