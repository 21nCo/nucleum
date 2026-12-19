import { describe, expect, it, vi } from "vitest";

const calls: string[] = [];

vi.mock("@nucleum/features/records/resource.actions", () => ({
  ResourceActions: class {
    star() {
      return { value: "star", callback: async () => void calls.push("star") };
    }
    archive() {
      return {
        value: "archive",
        callback: async () => void calls.push("archive")
      };
    }
    trash() {
      return {
        value: "delete",
        callback: async () => void calls.push("trash")
      };
    }
    copyLink() {
      return { value: "copyLink" };
    }
    maximize() {
      return { value: "open-in-full-screen" };
    }
  }
}));

const { isSpaceLoaded, resolveKeyedSpacePageMenu, resolveSpacePageMenu } =
  await import("./space-page-menu");

describe("space page menu", () => {
  it("reloads the space after star, archive and trash", async () => {
    const onChanged = vi.fn(async () => void calls.push("reload"));
    const menu = resolveSpacePageMenu({ id: "space:1" } as any, {
      isPinned: false,
      onRename: vi.fn(),
      onTogglePin: vi.fn(),
      onChanged
    });
    const items = menu.flatMap((group) => group.items ?? []);
    for (const value of ["star", "archive", "delete"]) {
      await items.find((item) => item.value === value)?.callback?.();
    }
    expect(calls).toEqual([
      "star",
      "reload",
      "archive",
      "reload",
      "trash",
      "reload"
    ]);
  });

  it("does not reload after rename or pin", async () => {
    const onChanged = vi.fn();
    const onRename = vi.fn();
    const onTogglePin = vi.fn();
    const menu = resolveSpacePageMenu({ id: "space:1" } as any, {
      isPinned: true,
      onRename,
      onTogglePin,
      onChanged
    });
    const items = menu.flatMap((group) => group.items ?? []);
    await items.find((item) => item.value === "rename")?.callback?.();
    expect(onRename).toHaveBeenCalled();
    await menu[0].items?.find((item) => item.value === "pin")?.callback?.();
    expect(onTogglePin).toHaveBeenCalledTimes(1);
    expect(onChanged).not.toHaveBeenCalled();
    expect(items.find((item) => item.value === "pin")?.label).toBe(
      "Unpin from app menu"
    );
  });

  it("sets the single-key letters as hints only while keyed", () => {
    const params = {
      isPinned: false,
      onRename: vi.fn(),
      onTogglePin: vi.fn(),
      onChanged: vi.fn()
    };
    const hints = (isKeyed: boolean) =>
      resolveKeyedSpacePageMenu({ id: "space:1" } as any, {
        ...params,
        isKeyed
      })
        .flatMap((group) => group.items ?? [])
        .map((item) => [item.value, item.hotKey]);
    expect(hints(true)).toEqual([
      ["star", "s"],
      ["pin", undefined],
      ["rename", undefined],
      ["copyLink", undefined],
      ["archive", "a"],
      ["delete", "Backspace"]
    ]);
    expect(hints(false)).toEqual([
      ["star", undefined],
      ["pin", undefined],
      ["rename", undefined],
      ["copyLink", undefined],
      ["archive", undefined],
      ["delete", undefined]
    ]);
  });

  it.each([
    ["a first load that failed", { isLoadFailed: true }],
    ["a missing record", { isMissing: true }],
    [
      "a snapshot kept after a failed reload",
      { id: "space:1", label: "Space", isLoadFailed: true }
    ],
    ["a nested space whose root did not load", { view: "sidenav" }]
  ])("offers no star, archive or trash for %s", (_name, space) => {
    expect(isSpaceLoaded(space as any)).toBe(false);
    const menu = resolveSpacePageMenu(space as any, {
      isPinned: false,
      onRename: vi.fn(),
      onTogglePin: vi.fn(),
      onChanged: vi.fn()
    });
    expect(
      menu.flatMap((group) => group.items ?? []).map((item) => item.value)
    ).toEqual(["pin", "rename"]);
  });

  it("treats a space with an id and no load failure as loaded", () => {
    expect(isSpaceLoaded({ id: "space:1" } as any)).toBe(true);
    expect(isSpaceLoaded(undefined)).toBe(false);
  });

  it("follows the shared resource menu order, with the view after edit", () => {
    const menu = resolveSpacePageMenu({ id: "space:1" } as any, {
      isPinned: false,
      onRename: vi.fn(),
      onTogglePin: vi.fn(),
      onChanged: vi.fn(),
      viewGroup: {
        group: "view",
        option: { label: "View", options: [], value: "wall", onChange: vi.fn() }
      },
      isMaximizeShown: true
    });
    expect(menu.map((group) => group.group)).toEqual([
      "state",
      "edit",
      "view",
      "share",
      "open",
      "more"
    ]);
  });
});
