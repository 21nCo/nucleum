import { describe, expect, it } from "vitest";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
import {
  isMediaTitlePanelShown,
  isNodeRightPanelShown,
  isNodeTocInline,
  isNodeSidePanelOpen,
  resolveNodeMinWidth
} from "@nucleum/features/memory/node/node-layout";

describe("resolveNodeMinWidth", () => {
  it("fits a markdown or heading note's content, gutter and right panel", () => {
    expect(
      resolveNodeMinWidth({ contentType: NodeType.NODULAR_MARKDOWN })
    ).toBe(1136);
    expect(resolveNodeMinWidth({ contentType: NodeType.HEADING2 })).toBe(1136);
  });

  it("fits another note's content and right panel", () => {
    expect(resolveNodeMinWidth({ contentType: NodeType.PDF })).toBe(1024);
    expect(resolveNodeMinWidth({ contentType: NodeType.WEB_PAGE })).toBe(1024);
  });

  it("scales with the interface size", () => {
    expect(
      resolveNodeMinWidth({ contentType: NodeType.NODULAR_MARKDOWN }, 18)
    ).toBe(1278);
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

describe("isNodeRightPanelShown", () => {
  const note = { contentType: NodeType.NODULAR_MARKDOWN };

  it("shows beside a note once its content and the panel fit", () => {
    expect(isNodeRightPanelShown(note, 1136)).toBe(true);
    expect(isNodeRightPanelShown(note, 1135)).toBe(false);
    expect(isNodeRightPanelShown({ contentType: NodeType.PDF }, 1024)).toBe(
      true
    );
    expect(isNodeRightPanelShown({ contentType: NodeType.PDF }, 1023)).toBe(
      false
    );
  });

  it("scales with the interface size", () => {
    expect(isNodeRightPanelShown(note, 1277, { remPx: 18 })).toBe(false);
    expect(isNodeRightPanelShown(note, 1278, { remPx: 18 })).toBe(true);
  });

  it("stays hidden in focus mode and while the right panel is hidden", () => {
    expect(isNodeRightPanelShown({ ...note, isInFocusMode: true }, 2000)).toBe(
      false
    );
    expect(isNodeRightPanelShown(note, 2000, { isCollapsed: true })).toBe(
      false
    );
  });
});

describe("isNodeTocInline", () => {
  it("lists the contents inline once the note, panel and list fit", () => {
    expect(isNodeTocInline(1600)).toBe(true);
    expect(isNodeTocInline(1599)).toBe(false);
    expect(isNodeTocInline(1799, 18)).toBe(false);
  });
});

describe("isMediaTitlePanelShown", () => {
  const renaming = {
    isConstrainedWidth: false,
    isInEditMode: true,
    isTitleInTopBar: false,
    isRightPanelShown: true,
    panel: ResourcePanelType.OVERVIEW as string | undefined
  };

  it.each<[string, Partial<typeof renaming>, boolean]>([
    ["in the narrow layout", { isConstrainedWidth: true, isInEditMode: false }, true],
    ["renamed with the right panel hidden", { isRightPanelShown: false }, true],
    ["renamed beside another view", { panel: ResourcePanelType.LINKS }, true],
    ["renamed beside its overview", {}, false],
    ["renamed beside its first view", { panel: undefined }, false],
    ["renamed in the top bar", { isTitleInTopBar: true, isRightPanelShown: false }, false],
    ["not renamed", { isInEditMode: false, isRightPanelShown: false }, false]
  ])("for media %s", (_name, state, isShown) => {
    expect(isMediaTitlePanelShown({ ...renaming, ...state })).toBe(isShown);
  });

  it("shows no title field for media that takes no edits", () => {
    const state = { ...renaming, isRightPanelShown: false, isReadOnly: true };
    expect(isMediaTitlePanelShown(state)).toBe(false);
    expect(isMediaTitlePanelShown({ ...state, isConstrainedWidth: true })).toBe(
      true
    );
  });
});
