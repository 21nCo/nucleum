import { describe, expect, it } from "vitest";
import {
  pushSpaceRecent,
  resolveSpaceStartItems,
  SPACE_RECENT_LIMIT
} from "@nucleum/features/spaces/space-start";
import { SpaceNavItemType } from "@nucleum/features/spaces/space.type";
import { Resource } from "@nucleum/datafn/resource.enum";

const item = (id: string, resourceType = Resource.node) => ({
  id,
  label: id,
  type: SpaceNavItemType.RESOURCE as const,
  resourceId: `r-${id}` as never,
  resourceType
});

describe("pushSpaceRecent", () => {
  it("puts the item first without repeats", () => {
    expect(pushSpaceRecent(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
  });

  it("keeps at most the limit", () => {
    const list = Array.from({ length: SPACE_RECENT_LIMIT }, (_, i) => `${i}`);
    const next = pushSpaceRecent(list, "new");
    expect(next).toHaveLength(SPACE_RECENT_LIMIT);
    expect(next[0]).toBe("new");
  });
});

describe("resolveSpaceStartItems", () => {
  const items = [
    item("a"),
    {
      id: "section",
      label: "Section",
      type: SpaceNavItemType.SECTION as const,
      children: [item("b"), item("c"), item("space", Resource.space)]
    }
  ];

  it("lists recent items still in the space, then starred ones not already listed", () => {
    const result = resolveSpaceStartItems({
      items,
      targets: {
        "r-b": { id: "r-b", isStarred: true },
        "r-c": { id: "r-c", isStarred: true }
      },
      recentIds: ["gone", "b", "a"],
      isOpenable: (entry) => entry.resourceType !== Resource.space
    });
    expect(result.recent.map((entry) => entry.id)).toEqual(["b", "a"]);
    expect(result.starred.map((entry) => entry.id)).toEqual(["c"]);
  });

  it("leaves out items that cannot open", () => {
    const result = resolveSpaceStartItems({
      items,
      targets: {},
      recentIds: ["space", "a"],
      isOpenable: (entry) => entry.resourceType !== Resource.space
    });
    expect(result.recent.map((entry) => entry.id)).toEqual(["a"]);
  });
});
