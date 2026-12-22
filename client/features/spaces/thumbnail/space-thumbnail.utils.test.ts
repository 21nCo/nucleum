import { describe, expect, it } from "vitest";
import { Resource } from "@nucleum/datafn/resource.enum";
import {
  SpaceNavItemType,
  type ISpaceNavItem
} from "@nucleum/features/spaces/space.type";
import {
  describeSpacePreview,
  resolveSpacePreview
} from "@nucleum/features/spaces/thumbnail/space-thumbnail.utils";

const resource = (id: string, label: string): ISpaceNavItem => ({
  id,
  label,
  type: SpaceNavItemType.RESOURCE,
  resourceId: `node:${id}`,
  resourceType: Resource.node
});

describe("resolveSpacePreview", () => {
  it("previews the first items in tree order and counts items and sections", () => {
    const preview = resolveSpacePreview(
      [
        resource("a", "Alpha"),
        {
          id: "s",
          label: "Reading",
          type: SpaceNavItemType.SECTION,
          children: [resource("b", " "), resource("c", "Gamma")]
        },
        { id: "d", label: "", type: SpaceNavItemType.DIVIDER },
        { id: "p", label: "Tasks", type: SpaceNavItemType.PAGE, path: "library/task" }
      ],
      3
    );
    expect(preview.items.map((item) => [item.id, item.label, item.icon])).toEqual([
      ["a", "Alpha", "hexagon"],
      ["b", "Untitled", "hexagon"],
      ["c", "Gamma", "hexagon"]
    ]);
    expect(preview.itemCount).toBe(4);
    expect(preview.sectionCount).toBe(1);
  });

  it("gives links to app pages the link icon", () => {
    const preview = resolveSpacePreview([
      { id: "p", label: "Tasks", type: SpaceNavItemType.PAGE, path: "library/task" }
    ]);
    expect(preview.items[0].icon).toBe("link");
  });

  it("is empty for a space with no items", () => {
    expect(resolveSpacePreview(undefined)).toEqual({
      items: [],
      itemCount: 0,
      sectionCount: 0
    });
  });
});

describe("describeSpacePreview", () => {
  it("names an empty space and adds sections only when there are some", () => {
    const empty = { items: [], itemCount: 0, sectionCount: 0 };
    expect(describeSpacePreview(empty)).toBe("Empty space");
    expect(describeSpacePreview({ ...empty, itemCount: 3 })).toBe("3 items");
    expect(describeSpacePreview({ ...empty, itemCount: 3, sectionCount: 1 })).toBe(
      "3 items · 1 section"
    );
  });

  it("counts sections in a space that has no links yet", () => {
    const sectionsOnly = { items: [], itemCount: 0, sectionCount: 2 };
    expect(describeSpacePreview(sectionsOnly)).toBe("2 sections");
  });
});
