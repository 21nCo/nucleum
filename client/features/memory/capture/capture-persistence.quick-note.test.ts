import { expect, it, vi } from "vitest";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { datafn } from "@nucleum/datafn/datafn.store";
import { resolveLocation } from "./capture-location";
import { saveQuickNote } from "./capture-persistence";

vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: { node: { mutate: vi.fn().mockResolvedValue({ ok: true }) } }
}));
vi.mock("@nucleum/shared-state/app-context/app.store", () => ({
  appStore: { addToRecents: vi.fn() }
}));
vi.mock("./capture-location", () => ({ resolveLocation: vi.fn() }));

it.each([{ latitude: 45, longitude: -45, accuracy: 2 }, undefined])(
  "stores an empty-body note with the resolved Capture location (%j)",
  async (location) => {
    vi.mocked(datafn.node.mutate).mockClear();
    vi.mocked(resolveLocation).mockResolvedValue(location);

    const id = await saveQuickNote("Buy milk");

    expect(datafn.node.mutate).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({
        operation: "insert",
        id,
        record: {
          id,
          metaType: "",
          label: "Buy milk",
          body: "",
          contentType: NodeType.NODULAR_MARKDOWN,
          metadata: { location }
        }
      })
    ]);
  }
);
