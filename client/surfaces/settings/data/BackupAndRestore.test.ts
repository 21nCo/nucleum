import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { beforeEach, expect, it, vi } from "vitest";

const { createBackupBlob, restoreBackup, toasts } = vi.hoisted(() => ({
  createBackupBlob: vi.fn<() => Promise<Blob>>(),
  restoreBackup: vi.fn<() => Promise<void>>(),
  toasts: { showProgress: vi.fn(), success: vi.fn(), error: vi.fn() }
}));

vi.mock("./backup-and-restore", () => ({ createBackupBlob, restoreBackup }));
vi.mock("@nucleum/shared-state/app-context/app.store", async () => {
  const { readable } = await import("svelte/store");
  return { appStore: readable({ product: "nucleum" }) };
});
vi.mock("@nucleum/datafn/datafn.store", async () => {
  const { readable } = await import("svelte/store");
  return {
    datafnRuntime: readable({ storage: {} }),
    refreshNucleumDatafnStatus: vi.fn()
  };
});
vi.mock("@nucleum/persistence/legacy-backup/discovery", () => ({
  detectLegacyLocalData: vi.fn().mockResolvedValue(undefined),
  exportLegacyLocalData: vi.fn()
}));
vi.mock("@nucleum/shared-state/files/file.store", () => ({
  fileStore: { downloadFromBlob: vi.fn().mockResolvedValue(true) }
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts
}));
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { error: vi.fn() }
}));

import BackupAndRestore from "./BackupAndRestore.svelte";

/** Holds an operation until the test has exercised the other control. */
function holdOperation<T>(value: T, outcome: "success" | "failure") {
  let finish = () => {};
  const pending = new Promise<T>((resolve, reject) => {
    finish = () => {
      if (outcome === "success") resolve(value);
      else reject(new Error("Test operation failed"));
    };
  });
  return { pending, finish };
}

beforeEach(() => vi.clearAllMocks());

it.each(["success", "failure"] as const)(
  "keeps backup and restore mutually exclusive and unlocks after %s",
  async (outcome) => {
    const file = new File(["{}"], "test-backup.json", {
      type: "application/json"
    });
    const backupOperation = holdOperation<Blob>(file, outcome);
    const restoreOperation = holdOperation<void>(undefined, outcome);
    createBackupBlob.mockReturnValueOnce(backupOperation.pending);
    restoreBackup.mockReturnValueOnce(restoreOperation.pending);

    let panel = render(BackupAndRestore);
    const getBackup = () => panel.getByRole("button", { name: "Backup" });
    const getRestore = () => panel.getByRole("button", { name: "Restore" });
    const dropBackup = () =>
      fireEvent.drop(getRestore().parentElement!, {
        dataTransfer: { files: [file] }
      });

    await fireEvent.click(getBackup());
    expect(createBackupBlob).toHaveBeenCalledTimes(1);
    expect(getRestore().matches(":disabled")).toBe(true);

    panel.unmount();
    panel = render(BackupAndRestore);
    expect(getRestore().matches(":disabled")).toBe(true);
    await dropBackup();
    expect(restoreBackup).not.toHaveBeenCalled();

    backupOperation.finish();
    await waitFor(() => expect(getRestore().matches(":disabled")).toBe(false));
    expect(getBackup().matches(":disabled")).toBe(false);

    const backupButton = getBackup();
    const startRestore = dropBackup();
    const tryBackup = fireEvent.click(backupButton);
    await Promise.all([startRestore, tryBackup]);
    expect(restoreBackup).toHaveBeenCalledTimes(1);
    expect(backupButton.matches(":disabled")).toBe(true);
    expect(createBackupBlob).toHaveBeenCalledTimes(1);

    restoreOperation.finish();
    await waitFor(() => expect(getRestore().matches(":disabled")).toBe(false));
    expect(getBackup().matches(":disabled")).toBe(false);
    expect(
      toasts[outcome === "success" ? "success" : "error"]
    ).toHaveBeenCalledTimes(2);
  }
);
