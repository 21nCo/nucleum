import { describe, expect, it, vi } from "vitest";
import {
  finishEditMode,
  registerEditModeFinisher
} from "@nucleum/shared-state/resources/edit-mode-finish";

describe("finishEditMode", () => {
  it("closes right away without a registered editor", async () => {
    const close = vi.fn();
    await finishEditMode("node:none", close);
    expect(close).toHaveBeenCalledOnce();
  });

  it("keeps edit mode open when the registered editor fails to finish", async () => {
    const close = vi.fn();
    const release = registerEditModeFinisher("node:a", async () => false);
    await finishEditMode("node:a", close);
    expect(close).not.toHaveBeenCalled();
    release();
  });

  it("closes after the registered editor finishes", async () => {
    const close = vi.fn();
    const release = registerEditModeFinisher("node:b", async () => true);
    await finishEditMode("node:b", close);
    expect(close).toHaveBeenCalledOnce();
    release();
    await finishEditMode("node:b", close);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("finishes every editor of a resource before closing", async () => {
    const steps: string[] = [];
    const releaseTop = registerEditModeFinisher("node:c", async () => {
      steps.push("top bar title");
      return true;
    });
    const releaseBody = registerEditModeFinisher("node:c", async () => {
      steps.push("body title");
      return true;
    });
    await finishEditMode("node:c", () => steps.push("close"));
    expect(steps).toEqual(["top bar title", "body title", "close"]);
    releaseTop();
    releaseBody();
  });

  it("keeps edit mode open when any editor fails to finish", async () => {
    const close = vi.fn();
    const later = vi.fn(async () => true);
    const releaseFailing = registerEditModeFinisher(
      "node:d",
      async () => false
    );
    const releaseLater = registerEditModeFinisher("node:d", later);
    await finishEditMode("node:d", close);
    expect(close).not.toHaveBeenCalled();
    expect(later).not.toHaveBeenCalled();
    releaseFailing();
    await finishEditMode("node:d", close);
    expect(later).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    releaseLater();
  });
});
