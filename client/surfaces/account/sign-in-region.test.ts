import { fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@tests/fixtures/match-media";

const mocks = vi.hoisted(() => {
  const refusal = async () => ({
    ok: false,
    error: { message: "Fake refusal" }
  });
  return {
    regions: [] as (string | undefined)[],
    client: {
      getSession: vi.fn(refusal),
      signInWithPassword: vi.fn(refusal),
      startPasswordReset: vi.fn(async () => ({
        ok: true,
        data: { sent: true }
      })),
      completePasswordReset: vi.fn(refusal),
      startSocialSignIn: vi.fn(refusal)
    }
  };
});

vi.mock("@nucleum/client/runtime/account/auth", () => ({
  authClient: async (params?: { region?: string }) => {
    mocks.regions.push(params?.region);
    return mocks.client;
  },
  resolveAuthFnSessionMode: () => "cookie",
  shouldUseAuthFnBearerSession: () => false
}));
vi.mock("@nucleum/surfaces/account/account-session", () => ({
  accountSession: {}
}));
vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { gotoPath: vi.fn(), openLink: vi.fn() }
}));
vi.mock("@nucleum/shared-state/product/product-presentation-host", () => ({
  requireAppLoadingView: () => undefined,
  requireProductLogo: () => undefined
}));

import account from "@nucleum/client/runtime/account/account.store";
import {
  UserDataMode,
  UserSessionType
} from "@nucleum/client/runtime/account/account.type";
import { clientStorage } from "@nucleum/persistence/client-storage";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import AccountForm from "./authentication/AccountForm.svelte";
import Signup from "./authentication/Signup.svelte";
import ForgotPassword from "./ForgotPassword.svelte";
import OAuthButtons from "./oauth/OAuthButtons.svelte";

const EMAIL = "fake@example.test";
const originalAccount = account.get();

const type = async (field: HTMLElement, value: string) =>
  fireEvent.input(field, { target: { value } });
const press = async (name: string) =>
  fireEvent.click(await screen.findByRole("button", { name }));

beforeEach(async () => {
  mocks.regions.length = 0;
  vi.clearAllMocks();
  account.set({
    userId: "test-user",
    userInfo: {
      id: "user:test-user",
      email: EMAIL,
      nickName: "Test person",
      joinDate: new Date(0),
      lastLogin: new Date(0),
      region: "useast"
    },
    dataMode: UserDataMode.CLOUD,
    sessionType: UserSessionType.RETURNING
  });
  await clientStorage.set(ClientStorageKey.REGION, "euwest");
  appStore.update(
    (value) =>
      ({
        ...value,
        isDebugMode: true,
        appData: { ...value.appData, oAuthConfig: [{ oauth_slug: "google" }] }
      }) as typeof value
  );
});

afterEach(async () => {
  account.set(originalAccount);
  await clientStorage.remove(ClientStorageKey.REGION);
});

describe("a sign-in form while another account is still confirmed", () => {
  it("signs in with a password in the stored region", async () => {
    render(AccountForm);
    await type(screen.getByPlaceholderText("username@email.com"), EMAIL);
    await type(screen.getByPlaceholderText("********"), "test-password");
    await press("Sign in");
    await vi.waitFor(() =>
      expect(mocks.client.signInWithPassword).toHaveBeenCalled()
    );
    expect(mocks.regions).toEqual(["euwest"]);
  });

  it("looks for a session in the stored region on the sign-up page", async () => {
    render(Signup);
    await vi.waitFor(() => expect(mocks.client.getSession).toHaveBeenCalled());
    expect(mocks.regions).toEqual(["euwest"]);
  });

  it("starts a provider sign-in in the stored region", async () => {
    render(OAuthButtons);
    await press("Continue with Google");
    await vi.waitFor(() =>
      expect(mocks.client.startSocialSignIn).toHaveBeenCalled()
    );
    expect(mocks.regions).toEqual(["euwest"]);
  });

  it("resets a password in the stored region", async () => {
    render(ForgotPassword);
    await type(screen.getByPlaceholderText("name@email.com"), EMAIL);
    await press("Send OTP");
    await type(await screen.findByPlaceholderText("123456"), "000000");
    await press("Continue");
    for (const field of await screen.findAllByPlaceholderText("********")) {
      await type(field, "Test-password-1");
    }
    await press("Reset password");
    await vi.waitFor(() =>
      expect(mocks.client.completePasswordReset).toHaveBeenCalled()
    );
    expect(mocks.regions).toEqual(["euwest", "euwest"]);
  });
});
