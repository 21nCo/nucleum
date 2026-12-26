import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
import { headingNodeTypes } from "@nucleum/features/memory/node/node.type";

/** Whether the node shows a side panel next to its content. */
export function isNodeSidePanelOpen(
  panel: string | undefined,
  isInFocusMode = false
) {
  return (
    !isInFocusMode &&
    !!panel &&
    panel !== ResourcePanelType.DEFAULT &&
    panel !== ResourcePanelType.CONTENT &&
    panel !== ResourcePanelType.NONE
  );
}

/**
 * Whether a non-media note shows its document at a constrained width, where
 * the document and a side panel take turns. Its own tab, the overview it
 * opens on, shows the document, as do the content and default views.
 */
export function isNodeContentShownNarrow(panel: string | undefined) {
  return (
    panel === ResourcePanelType.DEFAULT ||
    panel === ResourcePanelType.CONTENT ||
    panel === ResourcePanelType.NONE ||
    panel === ResourcePanelType.OVERVIEW
  );
}

/** Views a web or media note shows its overview under, in its right panel. */
const MEDIA_OVERVIEW_PANELS: readonly string[] = [
  ResourcePanelType.OVERVIEW,
  ResourcePanelType.INFO,
  ResourcePanelType.CONTENT,
  ResourcePanelType.DEFAULT
];

/** Whether a web or media note's right panel shows its overview. */
export function isMediaOverviewOpen(panel: string | undefined) {
  return !panel || MEDIA_OVERVIEW_PANELS.includes(panel);
}

/**
 * Whether a web or media note shows its title panel with the content: always
 * in its narrow layout, and at the wide width while its title is being edited
 * with no other title on screen, neither in the top bar nor in the overview.
 */
export function isMediaTitlePanelShown(state: {
  isConstrainedWidth: boolean;
  isInEditMode: boolean;
  /** Whether the title takes no edits, so there is no field to show. */
  isReadOnly?: boolean;
  isTitleInTopBar: boolean;
  /** Whether the right panel sits beside the content. */
  isRightPanelShown: boolean;
  panel: string | undefined;
}) {
  if (state.isConstrainedWidth) return true;
  if (!state.isInEditMode || state.isReadOnly || state.isTitleInTopBar)
    return false;
  return !state.isRightPanelShown || !isMediaOverviewOpen(state.panel);
}

/** Width in rem of the right panel beside a note's content. */
export const NODE_OVERVIEW_PANEL_REM = 28;

/**
 * Narrowest the note's content column gets beside the right panel, and the
 * table of contents gutter beside a markdown or heading note, in rem.
 */
const NODE_CONTENT_MIN_REM = 36;
const NODE_TOC_GUTTER_REM = 7;

/**
 * Narrowest container width, in pixels, at which a note lays its right panel
 * out beside its content: the narrowest content column and the 28rem panel,
 * plus the table of contents gutter for markdown and heading notes. Below
 * this width the note uses its narrow layout, with no right panel.
 */
export function resolveNodeMinWidth(
  node: { contentType?: NodeType | string },
  remPx = 16
) {
  const isMarkdown =
    node.contentType === NodeType.NODULAR_MARKDOWN ||
    headingNodeTypes.includes(node.contentType as NodeType);
  return (
    (NODE_CONTENT_MIN_REM +
      NODE_OVERVIEW_PANEL_REM +
      (isMarkdown ? NODE_TOC_GUTTER_REM : 0)) *
    remPx
  );
}

/**
 * Whether a note shows its right panel (its overview, or another view such
 * as Links) beside the content: at the wide width, outside focus mode, and
 * while the right panel isn't hidden.
 */
export function isNodeRightPanelShown(
  node: { contentType?: NodeType | string; isInFocusMode?: boolean },
  containerWidth: number,
  params: { remPx?: number; isCollapsed?: boolean } = {}
) {
  if (node.isInFocusMode || params.isCollapsed) return false;
  return containerWidth >= resolveNodeMinWidth(node, params.remPx ?? 16);
}

/** Width in rem of the table of contents listed inline beside a note. */
export const NODE_INLINE_TOC_REM = 16;

/**
 * Whether the table of contents beside a note with its overview panel shows
 * as a full list rather than a minimap: the container fits the reading width
 * (50rem), the panel, the list, and the gaps and padding.
 */
export function isNodeTocInline(containerWidth: number, remPx = 16) {
  return (
    containerWidth >=
    (50 + NODE_OVERVIEW_PANEL_REM + NODE_INLINE_TOC_REM + 6) * remPx
  );
}
