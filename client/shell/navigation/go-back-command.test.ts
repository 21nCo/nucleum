import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  backInTrail: vi.fn<() => boolean>(),
  goBack: vi.fn()
}));

vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { backInTrail: mocks.backInTrail, goBack: mocks.goBack }
}));
vi.mock("@nucleum/shell/notifications/ToastModalPortrait.svelte", () => ({
  default: {}
}));
vi.mock("@nucleum/shell/navigator/Navigator.svelte", () => ({ default: {} }));
vi.mock("@21n/ui/elements/ComingSoonView.svelte", () => ({ default: {} }));

import { shellCommands } from "@nucleum/shell/navigation/global-commands";

describe("Go back command", () => {
  beforeEach(() => {
    mocks.backInTrail.mockReset();
    mocks.goBack.mockReset();
  });

  it("goes back along the access trail from an open resource page", async () => {
    mocks.backInTrail.mockReturnValue(true);
    await shellCommands.go_back.fn();
    expect(mocks.backInTrail).toHaveBeenCalledOnce();
    expect(mocks.goBack).not.toHaveBeenCalled();
  });

  it("goes back in the browser history when no resource page is open", async () => {
    mocks.backInTrail.mockReturnValue(false);
    await shellCommands.go_back.fn();
    expect(mocks.goBack).toHaveBeenCalledOnce();
  });
});
