import type { McpFnToolDefinition } from '@mcpfn/core';
import { interfaceContract, type InterfaceApp } from '@nucleum/schema/interfaces';
import { captureLinkTool } from './capture-link.js';
import { captureNoteTool } from './capture-note.js';
import { currentFocusSessionTool } from './current-focus-session.js';
import { searchTool } from './search.js';
import type { McpCaller } from './shared.js';
import { startFocusSessionTool } from './start-focus-session.js';

/**
 * Operation ids of the v1 routes whose generated tool a hand-written tool
 * of the same name replaces; the server builds no generated tool for them.
 */
export const REPLACED_ROUTE_TOOLS: ReadonlySet<string> = new Set(['search']);

/**
 * The hand-written tools an app's MCP server serves beside the generated
 * ones: `search` for every app, and `capture_link` and `capture_note` where
 * the app exposes nodes (Memotron, and Nucleum, whose token sees every
 * app's tools), and `current_focus_session` and `start_focus_session` for
 * Pointron and Nucleum.
 */
export function handWrittenTools(app: InterfaceApp): McpFnToolDefinition<McpCaller>[] {
  const resources: readonly string[] = interfaceContract[app].resources;
  return [
    searchTool(app),
    ...(resources.includes('node') ? [captureLinkTool(app), captureNoteTool(app)] : []),
    ...(app === 'memotron' ? [] : [currentFocusSessionTool(app), startFocusSessionTool(app)])
  ];
}
