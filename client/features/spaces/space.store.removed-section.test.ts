import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  select: vi.fn(),
  namespace: "account-a",
  toastError: vi.fn(),
  toastSuccess: vi.fn()
}));

vi.mock("@nucleum/datafn/datafn.store", async () => {
  const { writable } = await import("svelte/store");
  return {
    datafn: {
      currentNamespace: () => mocks.namespace,
      space: { mutate: mocks.mutate, select: mocks.select }
    },
    datafnRuntime: writable(undefined)
  };
});
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { error: mocks.toastError, success: mocks.toastSuccess }
}));
vi.mock("@nucleum/shared-state/app-context/app.store", () => ({
  appStore: { addToRecents: vi.fn() }
}));
vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { openResource: vi.fn() }
}));

import { ActiveSpaceStore } from "@nucleum/features/spaces/space.store";

describe("adding a record to a section that was removed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mutate.mockResolvedValue({ ok: true });
    mocks.select.mockResolvedValue({
      id: "space:sections",
      label: "Space",
      items: [
        {
          id: "kept",
          label: "Kept",
          type: "resource",
          resourceId: "node:kept",
          resourceType: "node"
        }
      ]
    });
  });

  it("adds it at the top of the space and says so", async () => {
    const store = ActiveSpaceStore.resolve("space:sections");
    await store.init();
    const id = await store.addResource({
      resourceId: "node:captured",
      parentId: "section-removed"
    });
    expect(id).toBeDefined();
    expect(store.readItems().map((item) => item.resourceId)).toEqual([
      "node:captured",
      "node:kept"
    ]);
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "Its section was removed, so it was added at the top of the space"
    );
  });

  it("adds it inside a section that still exists, without a notice", async () => {
    mocks.select.mockResolvedValue({
      id: "space:with-section",
      label: "Space",
      items: [
        { id: "section-a", label: "Section", type: "section", children: [] }
      ]
    });
    const store = ActiveSpaceStore.resolve("space:with-section");
    await store.init();
    await store.addResource({
      resourceId: "node:captured",
      parentId: "section-a"
    });
    expect(
      store.readItems()[0].children?.map((item) => item.resourceId)
    ).toEqual(["node:captured"]);
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("puts it at the top without a notice when the parent exists but is not a section", async () => {
    const store = ActiveSpaceStore.resolve("space:sections-record-parent");
    mocks.select.mockResolvedValue({
      id: "space:sections-record-parent",
      label: "Space",
      items: [
        {
          id: "kept",
          label: "Kept",
          type: "resource",
          resourceId: "node:kept",
          resourceType: "node"
        }
      ]
    });
    await store.init();
    await store.addResource({ resourceId: "node:captured", parentId: "kept" });
    expect(store.readItems().map((item) => item.resourceId)).toEqual([
      "node:captured",
      "node:kept"
    ]);
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });
});
