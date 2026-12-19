import {
  defineMcpFnServer,
  type McpFnObjectSchema,
  type McpFnServerDeclaration,
  type McpFnToolDefinition,
  type McpFnToolVisibilityInput
} from '@mcpfn/core';
import { createDatafnMcpAdapter } from '@mcpfn/datafn';
import type { DatafnExecutor } from '@datafn/server';
import type { Route } from '@superfunctions/http';
import { nucleumDatafnSchema } from '@nucleum/schema/datafn';
import {
  interfaceContract,
  resolveInterfaceResources,
  type InterfaceApp,
  type InterfaceResourceContract
} from '@nucleum/schema/interfaces';
import { createInterfaceApiRouter, notVisible } from '../api/router.js';
import { resourceSegment } from '../api/resources.js';
import { REPLACED_ROUTE_TOOLS, handWrittenTools } from './tools/index.js';
import {
  IDEMPOTENCY_ARGUMENT,
  SCOPES_METADATA,
  idempotencySchema,
  updateIdempotencySchema,
  readAnnotations,
  toolResult,
  type JsonSchema,
  type McpApiCall,
  type McpCaller
} from './tools/shared.js';

export { SCOPES_METADATA, type McpApiCall, type McpCaller };

/** One app's MCP server declaration and the scope gate its runtime needs. */
export interface InterfaceMcpServer {
  declaration: McpFnServerDeclaration<McpCaller>;
  toolVisibility(input: McpFnToolVisibilityInput<McpCaller>): Promise<boolean>;
}

/**
 * DataFn executor handed to the `@mcpfn/datafn` adapter, which here only
 * gates tools by scope: nothing is exposed through its generated DataFn
 * tools, so it never runs a query or mutation. Every tool calls the app's
 * v1 REST API instead, which applies the shared-resource filters, derived
 * fields, reference checks, encryption refusal, idempotency and search
 * indexing that a direct DataFn call would skip.
 */
const contractOnlyExecutor: DatafnExecutor<never> = {
  schema: nucleumDatafnSchema as unknown as DatafnExecutor['schema'],
  query: refuseDirectDatafn,
  mutate: refuseDirectDatafn,
  transact: refuseDirectDatafn,
  search: refuseDirectDatafn
};

function refuseDirectDatafn(): never {
  throw new Error('The interface MCP servers call the v1 API, never DataFn directly.');
}

/**
 * Builds one app's MCP server from its v1 REST routes, which the interface
 * contract generates: a tool per route (list, get, create and update for
 * each exposed resource), never a delete or bulk tool, plus the
 * hand-written tools of `./tools/`, which replace the generated tool of the
 * same name (`search`). Read tools need the app's read scope and write
 * tools its read and write scopes, as the routes do. The declaration has
 * no side effects, so the same one serves requests and produces the
 * checked-in manifest.
 */
export function createInterfaceMcpServer(app: InterfaceApp): InterfaceMcpServer {
  const scopes = interfaceContract[app].scopes;
  const adapter = createDatafnMcpAdapter<McpCaller, never>({
    executor: contractOnlyExecutor,
    expose: {},
    context: refuseDirectDatafn,
    clientId: `mcp:${app}`,
    sessionScopes: (caller) => caller.scopes
  });
  const contracts = new Map(resolveInterfaceResources(app)
    .map((contract) => [resourceSegment(contract.resource), contract]));
  for (const route of createInterfaceApiRouter(app).getRoutes()) {
    if (REPLACED_ROUTE_TOOLS.has((route.meta as unknown as RouteMeta).operationId)) continue;
    const needed = route.method === 'GET' ? [scopes.read] : [scopes.read, scopes.write];
    const resource = (route.meta as { tags?: string[] } | undefined)?.tags?.[0] ?? '';
    adapter.registerTool(routeTool(route, contracts.get(resource), needed), { scopes: needed });
  }
  for (const tool of handWrittenTools(app)) {
    adapter.registerTool(tool, { scopes: tool.metadata?.[SCOPES_METADATA] as string[] });
  }
  return {
    declaration: defineMcpFnServer<McpCaller>({
      info: { name: app, version: '1.0.0' },
      registry: adapter.registry
    }),
    toolVisibility: (input) => adapter.toolVisibility(input)
  };
}

interface RouteMeta {
  operationId: string;
  summary: string;
  description: string;
  query?: Record<string, JsonSchema>;
  body?: JsonSchema & { properties?: Record<string, JsonSchema>; required?: string[] };
}

/**
 * The tool that calls one v1 route, given the contract of the resource it
 * serves. Its `scopes` are recorded in the tool's
 * metadata, so the manifest snapshot also catches a change of them.
 */
function routeTool(
  route: Route,
  contract: InterfaceResourceContract | undefined,
  scopes: string[]
): McpFnToolDefinition<McpCaller> {
  const meta = route.meta as unknown as RouteMeta;
  const name = meta.operationId.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  const item = route.path.endsWith('/:id');
  if (item && !contract) throw new Error(`${route.method} ${route.path} serves no resource of the contract.`);
  const idSchema: JsonSchema = { type: 'string', minLength: 1, description: 'The record id.' };
  const fields = route.method === 'GET' ? meta.query ?? {} : meta.body?.properties ?? {};
  for (const reserved of ['id', IDEMPOTENCY_ARGUMENT]) {
    if (reserved in fields) throw new Error(`${route.method} ${route.path} has a ${reserved} field, which a tool argument holds.`);
  }
  const properties: Record<string, JsonSchema> = {
    ...(item ? { id: idSchema } : {}),
    ...fields,
    ...(route.method === 'GET' ? {} : {
      [IDEMPOTENCY_ARGUMENT]: route.method === 'PATCH' ? updateIdempotencySchema : idempotencySchema
    })
  };
  const required = [
    ...(item ? ['id'] : []),
    ...(route.method === 'POST' ? meta.body?.required ?? [] : [])
  ];
  return {
    name,
    title: meta.summary,
    description: toolDescription(route, meta, contract?.description ?? ''),
    inputSchema: {
      type: 'object',
      properties,
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false
    } as McpFnObjectSchema,
    annotations: route.method === 'GET'
      ? readAnnotations
      : {
          readOnlyHint: false,
          destructiveHint: route.method === 'PATCH',
          idempotentHint: false,
          openWorldHint: false
        },
    metadata: { [SCOPES_METADATA]: scopes },
    handler: async (args, caller) => {
      const { id, [IDEMPOTENCY_ARGUMENT]: key, ...rest } = args;
      let path = route.path;
      if (item && contract) {
        const segment = idSegment(String(id));
        if (segment === null) return toolResult(notVisible(contract, String(id)).toResponse());
        path = route.path.replace(':id', segment);
      }
      const call: McpApiCall = { method: route.method as McpApiCall['method'], path };
      if (route.method === 'GET') {
        call.query = new URLSearchParams(Object.entries(rest).map(([field, value]) => [field, String(value)]));
      } else {
        call.body = rest;
        if (typeof key === 'string') call.idempotencyKey = key;
      }
      return toolResult(await caller.callApi(call));
    }
  };
}

/**
 * The percent-encoded path segment of a record id, or null for an id no
 * record can have that would not stay one segment: `.` and `..`, which URL
 * parsing collapses into the parent route, and a string with a lone UTF-16
 * surrogate, which has no UTF-8 encoding.
 */
function idSegment(id: string): string | null {
  if (id === '.' || id === '..') return null;
  try {
    return encodeURIComponent(id);
  } catch {
    return null;
  }
}

function toolDescription(route: Route, meta: RouteMeta, resourceDescription: string): string {
  if (route.method === 'GET') return `${meta.summary}. ${meta.description}`;
  const scope = meta.description.match(/Requires [^.]+\./)?.[0] ?? '';
  const update = route.method === 'PATCH'
    ? ' Sets only the fields given. A locked, archived or trashed record takes only `isLocked: false`, ' +
      '`isArchived: false` or `trashedAt: null` given alone (a trashed record only `trashedAt: null`); any other ' +
      'update of it fails with `read_only`. Fails with `not_found` if the record is deleted or hidden before the ' +
      'write lands, with `read_only` if it becomes read-only first, and with `conflict` if a reference field left ' +
      'out changes meanwhile; nothing changes then.'
    : '';
  return `${meta.summary}. ${resourceDescription}${update} ${scope} Pass \`${IDEMPOTENCY_ARGUMENT}\` to make retries safe.`.replace(/\s+/g, ' ');
}
