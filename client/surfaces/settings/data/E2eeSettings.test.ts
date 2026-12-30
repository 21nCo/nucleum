import { fireEvent, render, waitFor, within } from "@testing-library/svelte";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  saveSettings: vi.fn(),
  showConfirmation: vi.fn<(options: {
    confirmAction: { callback: () => Promise<boolean> };
  }) => void>(),
  showErrorToast: vi.fn(),
  logError: vi.fn()
}));

vi.mock("@nucleum/datafn/datafn.store", async () => {
  const { readable } = await import("svelte/store");
  return {
    datafnRuntime: readable({ mode: "sync" }),
    enableNucleumDatafnE2ee: mocks.saveSettings,
    changeNucleumDatafnE2eePassword: mocks.saveSettings,
    disableNucleumDatafnE2ee: mocks.saveSettings
  };
});
vi.mock("@nucleum/datafn/datafnE2ee.store", async () => {
  const { writable } = await import("svelte/store");
  return {
    datafnE2eeState: writable({ enabled: false, unlocked: true }),
    validateDatafnE2eePassword: () => ({ ok: true })
  };
});
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  confirmationNotification: { notify: mocks.showConfirmation },
  toasts: { error: mocks.showErrorToast }
}));
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { error: mocks.logError }
}));

import { datafnE2eeState } from "@nucleum/datafn/datafnE2ee.store";
import E2eeSettings from "./E2eeSettings.svelte";

beforeEach(() => {
  vi.clearAllMocks();
});

it.each([
  { action: "Change password", message: "Unable to change E2EE password" },
  { action: "Turn off E2EE", message: "Unable to turn off end-to-end encryption" }
])("shows the existing failure when selecting $action", async ({ action, message }) => {
  datafnE2eeState.set({ enabled: true, unlocked: true, keyRef: null });
  const panel = render(E2eeSettings);
  const formAction = () => panel.getByRole("button", { name: action });
  const turnOff = action === "Turn off E2EE";
  await fireEvent.click(formAction());
  if (!turnOff) {
    for (const input of panel.container.querySelectorAll("input[type=password]")) {
      await fireEvent.input(input, { target: { value: "test-password" } });
    }
  }
  const submit = async () => {
    if (turnOff) {
      const [confirmation] = mocks.showConfirmation.mock.lastCall!;
      expect(await confirmation.confirmAction.callback()).toBe(false);
    } else {
      const form = panel.getByRole("button", { name: "Cancel" }).parentElement!;
      await fireEvent.click(within(form).getByRole("button", { name: action }));
    }
  };

  mocks.saveSettings.mockRejectedValueOnce(
    new Error("Save refused", { cause: { code: "ACCOUNT_MISMATCH" } })
  );
  await submit();
  await waitFor(() => expect(mocks.showErrorToast).toHaveBeenCalledWith(message));
  expect(mocks.logError).not.toHaveBeenCalled();

  const otherFailure = new Error("Test operation failed");
  mocks.saveSettings.mockRejectedValueOnce(otherFailure);
  await submit();
  await waitFor(() => expect(mocks.showErrorToast).toHaveBeenCalledTimes(2));
  expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ error: otherFailure })
  );
});
