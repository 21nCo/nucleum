import { afterEach, describe, expect, it, vi } from "vitest";
import {
  finishEditMode,
  registerEditModeFinisher
} from "@nucleum/shared-state/resources/edit-mode-finish";
import { registerCollectionEditFinisher } from "./collection-edit-finish";

describe("collection edit mode finisher", () => {
  let release: (() => void) | undefined;

  afterEach(() => release?.());

  it("saves the typed title before edit mode closes", async () => {
    const steps: string[] = [];
    release = registerCollectionEditFinisher("collection:1", {
      isInEditMode: () => true,
      saveTitle: async () => void steps.push("save")
    });

    await finishEditMode("collection:1", () => steps.push("close"));

    expect(steps).toEqual(["save", "close"]);
  });

  it("does not save when entering edit mode", async () => {
    const saveTitle = vi.fn(async () => {});
    release = registerCollectionEditFinisher("collection:1", {
      isInEditMode: () => false,
      saveTitle
    });
    const close = vi.fn();

    await finishEditMode("collection:1", close);

    expect(saveTitle).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it("keeps edit mode open when the save fails", async () => {
    release = registerCollectionEditFinisher("collection:1", {
      isInEditMode: () => true,
      saveTitle: async () => {
        throw new Error("offline");
      }
    });
    const close = vi.fn();

    await expect(finishEditMode("collection:1", close)).rejects.toThrow(
      "offline"
    );

    expect(close).not.toHaveBeenCalled();
  });

  it("saves the body title alongside the top bar title's editor", async () => {
    const steps: string[] = [];
    release = registerCollectionEditFinisher("collection:1", {
      isInEditMode: () => true,
      saveTitle: async () => void steps.push("body title")
    });
    const releaseTopBar = registerEditModeFinisher("collection:1", async () => {
      steps.push("top bar title");
      return true;
    });

    await finishEditMode("collection:1", () => steps.push("close"));
    releaseTopBar();

    expect(steps).toEqual(["body title", "top bar title", "close"]);
  });
});
