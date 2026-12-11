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

  it("names the default view Overview for every note type", () => {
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

  it("names a media note's narrow-width details tab Info", () => {
    const info = resolvePanelOptions(note(NodeType.PDF), {
      isConstrainedWidth: true
    }).find((option) => option.value === ResourcePanelType.INFO);
    expect(info?.label).toBe("Info");
  });

  it("keeps a markdown note's tabs the same at every width", () => {
    expect(values(note(NodeType.NODULAR_MARKDOWN), true)).toEqual(
      values(note(NodeType.NODULAR_MARKDOWN), false)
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
