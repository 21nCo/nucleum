import { describe, expect, it, vi } from "vitest";

vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { closeResource: vi.fn(), openResource: vi.fn() }
}));
vi.mock("@nucleum/shared-state/preferences/ui-state/uiState.store", () => ({
  uiState: { getState: vi.fn(), setState: vi.fn() }
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { success: vi.fn() },
  inlineToasts: { success: vi.fn() }
}));
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() }
}));

import { dismissCapture } from "@nucleum/features/memory/capture/capture-completion";

describe("the narrow-width Capture close button", () => {
  it("clears the capture, then closes it in the page that embeds it", () => {
    const calls: string[] = [];
    dismissCapture(
      () => calls.push("reset"),
      () => calls.push("close")
    );
    expect(calls).toEqual(["reset", "close"]);
  });

  it("only clears a capture that no page embeds", () => {
    const reset = vi.fn();
    dismissCapture(reset);
    expect(reset).toHaveBeenCalledOnce();
  });
});
