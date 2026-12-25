import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IHighlightStore } from "@nucleum/features/memory/common/highlighters/highlight.type";

const { kv } = vi.hoisted(() => ({ kv: { saved: null as unknown } }));

vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: {
    kv: {
      signal: () => ({
        subscribe: (run: (value: unknown) => void) => run(kv.saved)
      })
    }
  }
}));

async function loadSaved(highlighters: IHighlightStore["highlighters"]) {
  kv.saved = { highlighters };
  const { highlightStore } =
    await import("@nucleum/features/memory/common/highlighters/highlight.store");
  return get(highlightStore).highlighters;
}

describe("A saved highlight colour list", () => {
  beforeEach(() => vi.resetModules());

  it("gets the corrected names for the old defaults", async () => {
    const loaded = await loadSaved([
      { id: "1", label: "Red", color: "#be8686" },
      { id: "2", label: "Orange", color: "#f6e05e", isArchived: true },
      { id: "3", label: "Yellow", color: "#88c0d0" },
      { id: "4", label: "Green", color: "#a3be8c" },
      { id: "5", label: "Cyan", color: "#d08770" }
    ]);

    expect(loaded).toEqual([
      { id: "1", label: "Red", color: "#be8686" },
      { id: "2", label: "Yellow", color: "#f6e05e", isArchived: true },
      { id: "3", label: "Blue", color: "#88c0d0" },
      { id: "4", label: "Green", color: "#a3be8c" },
      { id: "5", label: "Orange", color: "#d08770" }
    ]);
  });

  it("keeps customized names, colours and entries", async () => {
    const customized = [
      { id: "2", label: "Important", color: "#f6e05e" },
      { id: "3", label: "Yellow", color: "#ffff00" },
      { id: "9", label: "Cyan", color: "#d08770" }
    ];

    expect(await loadSaved(customized)).toEqual(customized);
  });
});
