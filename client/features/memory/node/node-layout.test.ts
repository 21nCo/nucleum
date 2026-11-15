import { describe, expect, it } from "vitest";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
import {
  isNodeOverviewPanelShown,
  isNodeTocInline,
  isNodeSidePanelOpen,
  resolveNodeMinWidth
} from "@nucleum/features/memory/node/node-layout";

describe("resolveNodeMinWidth", () => {
  it("gives markdown and heading nodes the three-column width", () => {
    expect(
      resolveNodeMinWidth({ contentType: NodeType.NODULAR_MARKDOWN })
    ).toBe(1200);
    expect(resolveNodeMinWidth({ contentType: NodeType.HEADING2 })).toBe(1200);
  });

  it("gives other nodes the two-column width", () => {
    expect(resolveNodeMinWidth({ contentType: NodeType.TWEET })).toBe(1000);
  });

  it("needs room for the content and an open side panel", () => {
    expect(
      resolveNodeMinWidth({
        contentType: NodeType.HEADING2,
        panel: ResourcePanelType.OVERVIEW
      })
    ).toBe(1296);
    expect(
      resolveNodeMinWidth(
        {
          contentType: NodeType.NODULAR_MARKDOWN,
          panel: ResourcePanelType.ACTIVITY
        },
        20
      )
    ).toBe(1620);
  });

  it("ignores the side panel in focus mode", () => {
    expect(
      resolveNodeMinWidth({
        contentType: NodeType.HEADING2,
        panel: ResourcePanelType.OVERVIEW,
        isInFocusMode: true
      })
    ).toBe(1200);
  });
});

describe("isNodeSidePanelOpen", () => {
  it("treats content and default as no side panel", () => {
    expect(isNodeSidePanelOpen(ResourcePanelType.CONTENT)).toBe(false);
    expect(isNodeSidePanelOpen(ResourcePanelType.DEFAULT)).toBe(false);
    expect(isNodeSidePanelOpen(ResourcePanelType.NONE)).toBe(false);
    expect(isNodeSidePanelOpen(undefined)).toBe(false);
    expect(isNodeSidePanelOpen(ResourcePanelType.LINKS)).toBe(true);
  });
});

describe("isNodeOverviewPanelShown", () => {
  const note = { contentType: NodeType.NODULAR_MARKDOWN };

  it("shows beside a note once the narrowest content, panel and gutter fit", () => {
    expect(isNodeOverviewPanelShown(note, 1136)).toBe(true);
    expect(isNodeOverviewPanelShown(note, 1135)).toBe(false);
  });

  it("scales with the interface size", () => {
    expect(isNodeOverviewPanelShown(note, 1277, 18)).toBe(false);
    expect(isNodeOverviewPanelShown(note, 1278, 18)).toBe(true);
  });

  it("gives way to another open panel and to focus mode", () => {
    expect(
      isNodeOverviewPanelShown(
        { ...note, panel: ResourcePanelType.LINKS },
        2000
      )
    ).toBe(false);
    expect(
      isNodeOverviewPanelShown({ ...note, isInFocusMode: true }, 2000)
    ).toBe(false);
    expect(
      isNodeOverviewPanelShown(
        { ...note, panel: ResourcePanelType.CONTENT },
        2000
      )
    ).toBe(true);
  });

  it("is only for markdown and heading notes", () => {
    expect(
      isNodeOverviewPanelShown({ contentType: NodeType.TWEET }, 2000)
    ).toBe(false);
  });
});

describe("isNodeTocInline", () => {
  it("lists the contents inline once the note, panel and list fit", () => {
    expect(isNodeTocInline(1600)).toBe(true);
    expect(isNodeTocInline(1599)).toBe(false);
    expect(isNodeTocInline(1799, 18)).toBe(false);
  });
});
