import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
import { resolveMinWidth } from "@nucleum/shell/layout.utils";
import { headingNodeTypes } from "@nucleum/features/memory/node/node.type";

/**
 * Width in rem that a node page needs to show its content beside an open side
 * panel: the 50rem content column, the 28rem panel, and their gap and padding.
 */
export const NODE_CONTENT_WITH_PANEL_REM = 81;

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

/**
 * Narrowest container width, in pixels, at which a node page keeps its wide
 * layout. Markdown and heading nodes lay out content between a gutter and a
 * table of contents; an open side panel needs room for the content column
 * and the panel. Below this width the node uses its constrained layout.
 */
export function resolveNodeMinWidth(
  node: {
    contentType?: NodeType | string;
    panel?: string;
    isInFocusMode?: boolean;
  },
  remPx = 16
) {
  const isMarkdown =
    node.contentType === NodeType.NODULAR_MARKDOWN ||
    headingNodeTypes.includes(node.contentType as NodeType);
  const columns = resolveMinWidth(isMarkdown ? 3 : 2);
  if (!isNodeSidePanelOpen(node.panel, node.isInFocusMode)) return columns;
  return Math.max(columns, NODE_CONTENT_WITH_PANEL_REM * remPx);
}

/** Width in rem of the overview side panel beside a note's content. */
export const NODE_OVERVIEW_PANEL_REM = 28;

/**
 * Narrowest the note's content column gets beside the overview panel, plus
 * the table of contents gutter and the gaps, in rem. The content column
 * shrinks from its reading width down to this before the panel gives way.
 */
const NODE_OVERVIEW_CONTENT_MIN_REM = 36;
const NODE_OVERVIEW_GUTTER_REM = 7;

/**
 * Whether a markdown or heading note shows its overview side panel (pinned
 * properties, side note, details) beside the content. It shows whenever no
 * other panel is open, outside focus mode, and the container fits the
 * narrowest content column, the panel and the gutter.
 */
export function isNodeOverviewPanelShown(
  node: {
    contentType?: NodeType | string;
    panel?: string;
    isInFocusMode?: boolean;
  },
  containerWidth: number,
  remPx = 16
) {
  const isMarkdown =
    node.contentType === NodeType.NODULAR_MARKDOWN ||
    headingNodeTypes.includes(node.contentType as NodeType);
  if (!isMarkdown || node.isInFocusMode) return false;
  if (isNodeSidePanelOpen(node.panel)) return false;
  return (
    containerWidth >=
    (NODE_OVERVIEW_CONTENT_MIN_REM +
      NODE_OVERVIEW_PANEL_REM +
      NODE_OVERVIEW_GUTTER_REM) *
      remPx
  );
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
