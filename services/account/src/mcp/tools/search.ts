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
 * filter and field projection apply, and it declares the route's result
 * as its output schema. It needs only the app's read scope.
 */
export function searchTool(app: InterfaceApp): McpFnToolDefinition<McpCaller> {
  const { restPath, scopes } = interfaceContract[app];
  const searchable = searchableResources(app);
  const covered = searchable
    .map((resource) => `\`${resource}\` (${interfaceResources[resource as keyof typeof interfaceResources].description.replace(/\.$/, '')})`)
    .join(', ');
  return {
    name: 'search',
    title: 'Search records',
    description:
      `Finds ${app} records whose text matches \`q\` and returns them best match first, each with its ` +
      `resource, id, relevance score and fields. Covers ${covered}. Pass \`resource\` to search only one ` +
      `of them; read a match again with its \`get_<resource>\` tool. ` +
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
    outputSchema: {
      type: 'object',
      properties: {
        data: {
          type: 'array',
          description: 'Matches, best first.',
          items: {
            type: 'object',
            properties: {
              resource: { type: 'string', enum: searchable },
              id: { type: 'string' },
              score: { type: 'number' },
              record: { type: 'object', description: 'The record\'s fields, as its get tool returns them.' }
            },
            required: ['resource', 'id', 'score', 'record']
          }
        }
      },
      required: ['data']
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
