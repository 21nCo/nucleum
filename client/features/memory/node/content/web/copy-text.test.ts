import { beforeEach, describe, expect, it, vi } from "vitest";

const { copyToClipboard, success, error } = vi.hoisted(() => ({
  copyToClipboard: vi.fn(async (_text: string) => {}),
  success: vi.fn(),
  error: vi.fn()
}));
vi.mock("@21n/shared-utils/clipboard", () => ({ copyToClipboard }));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { success, error }
}));

import { copyTextWithToast } from "@nucleum/features/memory/node/content/web/copy-text";

describe("copyTextWithToast", () => {
  beforeEach(() => {
    copyToClipboard.mockClear();
    success.mockClear();
    error.mockClear();
  });

  it("copies the text and confirms it", async () => {
    await copyTextWithToast("A ship in port is safe.");
    expect(copyToClipboard).toHaveBeenCalledWith("A ship in port is safe.");
    expect(success).toHaveBeenCalledWith("Text copied to clipboard");
  });

  it("does nothing without text", async () => {
    await copyTextWithToast("");
    await copyTextWithToast(undefined);
    expect(copyToClipboard).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
  });

  it("says the copy failed when the browser refuses it", async () => {
    copyToClipboard.mockRejectedValueOnce(new Error("denied"));
    await copyTextWithToast("A ship in port is safe.");
    expect(success).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith("Couldn't copy the text");
  });
});
