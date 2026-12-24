import { fireEvent, render, screen } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const { writable } = require("svelte/store") as typeof import("svelte/store");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    })
  });
  return {
    page: writable({ url: new URL("https://fake.example.test/account/login") }),
    prepareEmailAuth: vi.fn(),
    startPasswordReset: vi.fn(),
    startSocialSignIn: vi.fn()
  };
});

vi.mock("$app/stores", () => ({ page: mocks.page }));
vi.mock("@nucleum/client/runtime/account/auth", () => ({
  authClient: async () => ({
    prepareEmailAuth: mocks.prepareEmailAuth,
    startPasswordReset: mocks.startPasswordReset,
    startSocialSignIn: mocks.startSocialSignIn
  }),
  resolveAuthFnSessionMode: () => "cookie",
  shouldUseAuthFnBearerSession: () => false
}));
vi.mock("@nucleum/client/runtime/account/legacy-region", () => ({
  detectUserRegion: async () => "useast"
}));
vi.mock("@nucleum/surfaces/account/account-session", () => ({
  accountSession: { gotoPostAuthRoute: vi.fn() }
}));
vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { gotoPath: vi.fn(), openLink: vi.fn() }
}));
vi.mock("@nucleum/shared-state/product/surface-config-host", () => ({
  requireSurfaceProductConfig: () => ({ oAuthProviders: ["google", "apple"] })
}));

import CloudSyncLogin from "./CloudSyncLogin.svelte";
import ForgotPassword from "./ForgotPassword.svelte";

const trustLabel = "Trust this device for 30 days";
const field = (value: string) =>
  screen.getByDisplayValue(value) as HTMLInputElement;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prepareEmailAuth.mockResolvedValue({ ok: true, data: {} });
  mocks.startPasswordReset.mockResolvedValue({ ok: true, data: { sent: true } });
  mocks.startSocialSignIn.mockResolvedValue({
    ok: false,
    error: { message: "Fake refusal" }
  });
});

describe("sign-in controls", () => {
  it("names each compact provider button and starts that provider", async () => {
    render(CloudSyncLogin);

    expect(
      screen.getByRole("button", { name: "Continue with Apple" })
    ).toBeTruthy();
    await fireEvent.click(
      screen.getByRole("button", { name: "Continue with Google" })
    );

    await vi.waitFor(() =>
      expect(mocks.startSocialSignIn).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "google" })
      )
    );
  });

  it("names the password visibility action and keeps the value", async () => {
    render(CloudSyncLogin);
    await fireEvent.input(
      screen.getByPlaceholderText("username@email.com"),
      { target: { value: "fake@example.test" } }
    );
    await fireEvent.click(screen.getByRole("button", { name: "Enter password" }));
    await fireEvent.input(await screen.findByPlaceholderText("********"), {
      target: { value: "fake-value" }
    });

    await fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(field("fake-value").type).toBe("text");
    await fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(field("fake-value").type).toBe("password");
  });

  it("keeps the trust option off by default", () => {
    render(CloudSyncLogin);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(trustLabel)).toBeNull();
  });

  it("offers trust as one named checkbox that toggles once", async () => {
    render(CloudSyncLogin, { dev_isShowTrustOption: true });
    const checkbox = screen.getByRole("checkbox", {
      name: trustLabel
    }) as HTMLInputElement;
    expect(checkbox.closest("button")).toBeNull();
    expect(checkbox.checked).toBe(true);

    await fireEvent.click(screen.getByText(trustLabel));
    expect(checkbox.checked).toBe(false);
    await fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
  });
});

describe("reset password controls", () => {
  it("names each visibility button by its field and leaves the other alone", async () => {
    render(ForgotPassword);
    await fireEvent.input(screen.getByPlaceholderText("name@email.com"), {
      target: { value: "fake@example.test" }
    });
    await fireEvent.click(screen.getByRole("button", { name: "Send OTP" }));
    await fireEvent.input(await screen.findByPlaceholderText("123456"), {
      target: { value: "000000" }
    });
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const [first, second] = await screen.findAllByPlaceholderText("********");
    await fireEvent.input(first, { target: { value: "fake-new" } });
    await fireEvent.input(second, { target: { value: "fake-confirm" } });

    const showNew = screen.getByRole("button", { name: "Show new password" });
    expect(await fireEvent.mouseDown(showNew)).toBe(false);
    await fireEvent.click(showNew);
    expect(field("fake-new").type).toBe("text");
    expect(field("fake-confirm").type).toBe("password");
    expect(
      screen.getByRole("button", { name: "Hide new password" })
    ).toBeTruthy();

    await fireEvent.click(
      screen.getByRole("button", { name: "Show confirm password" })
    );
    expect(field("fake-confirm").type).toBe("text");
    expect(
      screen.getByRole("button", { name: "Hide confirm password" })
    ).toBeTruthy();
  });
});
