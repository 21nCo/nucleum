import type { McpFnObjectSchema, McpFnToolDefinition } from '@mcpfn/core';
import { interfaceContract, interfaceResources, type InterfaceApp } from '@nucleum/schema/interfaces';
import { searchableResources } from '../../api/router.js';
import { SCOPES_METADATA, readAnnotations, toolResult, type McpCaller } from './shared.js';

/** The longest search text the v1 search route accepts. */
const MAX_QUERY_LENGTH = 256;
/** The v1 search route's default and largest page of matches. */
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

/**
 * The `search` tool of an app: full-text search over the resources the
 * app's v1 search route covers (SearchFn over the indexed resources its
 * tokens reach without a shared filter; every indexed one for `nucleum`).
 * It calls that route as the caller, so the route's scope check, app
 * filter and field projection apply. It declares no output schema, so its
 * errors keep `structuredContent.error` like every other tool (the MCP
 * server drops structured content from errors of tools that declare one);
 * the description gives the result shape instead. It needs only the app's
 * read scope.
 */
export function searchTool(app: InterfaceApp): McpFnToolDefinition<McpCaller> {
  const { restPath, scopes } = interfaceContract[app];
  const searchable = searchableResources(app);
  const covered = searchable
    .map((resource) =>
      `\`${resource}\` (${interfaceResources[resource as keyof typeof interfaceResources].description.replace(/\.$/, '')}; ` +
      `read with \`${getToolName(resource)}\`)`)
    .join(', ');
  return {
    name: 'search',
    title: 'Search records',
    description:
      `Finds ${app} records whose text matches \`q\` and returns \`{ data: [{ resource, id, score, record }] }\`, ` +
      `best match first, where \`record\` holds the fields the resource's get tool returns. ` +
      `Covers ${covered}. Pass \`resource\` to search only one of them. ` +
      `Requires ${scopes.read}${app === 'nucleum' ? '' : ' (or nucleum)'}.`,
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', minLength: 1, maxLength: MAX_QUERY_LENGTH, description: 'Text to search for.' },
        resource: { type: 'string', enum: searchable, description: 'Search only this resource.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_LIMIT,
          default: DEFAULT_LIMIT,
          description: 'Most matches to return.'
        }
      },
      required: ['q'],
      additionalProperties: false
    } as McpFnObjectSchema,
    annotations: readAnnotations,
    metadata: { [SCOPES_METADATA]: [scopes.read] },
    handler: async (args, caller) => {
      const query = new URLSearchParams({ q: String(args.q) });
      if (args.resource !== undefined) query.set('resource', String(args.resource));
      if (args.limit !== undefined) query.set('limit', String(args.limit));
      return toolResult(await caller.callApi({ method: 'GET', path: `${restPath}/search`, query }));
    }
  };
}

/** The generated get tool of a resource: `get_` and its name in snake_case, as tools.ts names route tools. */
function getToolName(resource: string): string {
  return `get_${resource.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}`;
}
