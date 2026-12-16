import { describe, expect, it } from "vitest";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
import {
  resolveNodeContextMenu,
  resolvePanelOptions
} from "@nucleum/features/memory/node/node.store";

import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import type { INode } from "@nucleum/features/memory/node/node.type";

function note(contentType: NodeType) {
  return { id: "node:1", label: "Note", contentType } as unknown as INode;
}

function values(node: INode, isConstrainedWidth: boolean) {
  return resolvePanelOptions(node, { isConstrainedWidth }).map(
    (option) => option.value
  );
}

describe("resolvePanelOptions", () => {
  it("gives a media note a separate Overview tab at a constrained width", () => {
    expect(values(note(NodeType.PDF), true)).toEqual([
      ResourcePanelType.OVERVIEW,
      ResourcePanelType.INFO,
      ResourcePanelType.LINKS,
      ResourcePanelType.ACTIVITY
    ]);
    expect(values(note(NodeType.PDF), false)).not.toContain(
      ResourcePanelType.INFO
    );
  });

  it("names the first view Overview at the wide width", () => {
    for (const type of [
      NodeType.NODULAR_MARKDOWN,
      NodeType.PDF,
      NodeType.WEB_PAGE,
      NodeType.SIMPLE_TEXT
    ]) {
      expect(resolvePanelOptions(note(type))[0]).toMatchObject({
        label: "Overview",
        icon: "overview"
      });
    }
  });

  it("names the first view after the note's type at a constrained width", () => {
    const first = (type: NodeType) =>
      resolvePanelOptions(note(type), { isConstrainedWidth: true })[0]?.label;
    expect(first(NodeType.NODULAR_MARKDOWN)).toBe("Markdown");
    expect(first(NodeType.PDF)).toBe("PDF");
    expect(first(NodeType.WEB_PAGE)).toBe("Web page");
  });

  it("names a media note's narrow-width details view Overview", () => {
    const info = resolvePanelOptions(note(NodeType.PDF), {
      isConstrainedWidth: true
    }).find((option) => option.value === ResourcePanelType.INFO);
    expect(info?.label).toBe("Overview");
  });

  it("gives a markdown note an Overview view at a narrow width, but not on a phone", () => {
    const markdownValues = (isOverviewViewShown: boolean) =>
      resolvePanelOptions(note(NodeType.NODULAR_MARKDOWN), {
        isConstrainedWidth: true,
        isOverviewViewShown
      }).map((option) => option.value);
    expect(markdownValues(true)).toEqual([
      ResourcePanelType.CONTENT,
      ResourcePanelType.INFO,
      ResourcePanelType.LINKS,
      ResourcePanelType.ACTIVITY
    ]);
    expect(markdownValues(false)).not.toContain(ResourcePanelType.INFO);
    expect(values(note(NodeType.NODULAR_MARKDOWN), false)).not.toContain(
      ResourcePanelType.INFO
    );
  });

  it("leaves the Overview tab out for notes the overview pane does not show", () => {
    expect(values(note(NodeType.SIMPLE_TEXT), true)).not.toContain(
      ResourcePanelType.INFO
    );
  });

  it("offers no side panels in a maximized media note's menu", () => {
    const values = (isPanelViewHidden: boolean) =>
      resolveNodeContextMenu(note(NodeType.PDF), ResourceAccessPoint.SELF, {
        isPanelViewHidden
      }).flatMap((group) => group.items.map((item) => item.value));
    expect(values(false)).toContain(ResourcePanelType.LINKS);
    expect(values(true)).not.toContain(ResourcePanelType.LINKS);
    expect(values(true)).not.toContain(ResourcePanelType.SIDENOTES);
  });
});
