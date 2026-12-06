import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  result: { ok: true } as unknown
}));

vi.mock("@nucleum/datafn/datafn.store", () => {
  const mutate = vi.fn(async () => mocks.result);
  return {
    datafn: {
      node: { mutate },
      objective: { mutate },
      view: { mutate },
      collection: { mutate }
    }
  };
});
vi.mock("@nucleum/features/spaces/space.store", () => ({
  insertSpace: vi.fn(async () => "space:new")
}));

import { Resource } from "@nucleum/datafn/resource.enum";
import { createSpaceItemRecord } from "@nucleum/features/spaces/space-item-create";

describe("createSpaceItemRecord", () => {
  beforeEach(() => {
    mocks.result = { ok: true };
  });

  it.each([Resource.node, Resource.objective, Resource.collection])(
    "returns the id of a saved %s",
    async (resource) => {
      const id = await createSpaceItemRecord(resource, "New");
      expect(id).toMatch(new RegExp(`^${resource}:`));
    }
  );

  it.each([Resource.node, Resource.objective, Resource.collection])(
    "rejects when DataFn refuses a new %s, so no item is added for it",
    async (resource) => {
      mocks.result = { ok: false, error: new Error("refused") };
      await expect(createSpaceItemRecord(resource, "New")).rejects.toThrow(
        "refused"
      );
    }
  );
});
