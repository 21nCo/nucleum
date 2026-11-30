import type { McpFnObjectSchema, McpFnToolDefinition } from '@mcpfn/core';
import { interfaceContract, type InterfaceApp } from '@nucleum/schema/interfaces';
import { validationProblem } from '../../api/problem.js';
import { resourceSegment } from '../../api/resources.js';
import {
  IDEMPOTENCY_ARGUMENT,
  SCOPES_METADATA,
  idempotencySchema,
  toolResult,
  type McpCaller
} from './shared.js';

/** The node content type the apps give a saved web page. */
const WEB_PAGE = 'WEB_PAGE';
const MAX_URL_LENGTH = 2048;

/**
 * The `capture_link` tool, served by the apps that expose nodes (Memotron
 * and Nucleum): saves a web page as one `WEB_PAGE` node through the app's
 * v1 node create route, as the app's link capture does. The URL must be an
 * absolute http or https URL; its fragment is dropped, and the label
 * defaults to the URL's host and path. The create route applies the write
 * scope check, idempotency and search indexing, so a repeat with the same
 * `idempotencyKey` returns the first node without writing again.
 */
export function captureLinkTool(app: InterfaceApp): McpFnToolDefinition<McpCaller> {
  const { restPath, scopes } = interfaceContract[app];
  return {
    name: 'capture_link',
    title: 'Capture a link',
    description:
      'Saves a web page link as a note (a `WEB_PAGE` node) and returns the node. `url` must be an absolute ' +
      'http or https URL; its `#fragment` is dropped. `label` defaults to the URL\'s host and path. ' +
      `Requires ${scopes.write}${app === 'nucleum' ? '' : ' (or nucleum)'}. ` +
      `Pass \`${IDEMPOTENCY_ARGUMENT}\` to make retries safe.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 1, maxLength: MAX_URL_LENGTH, description: 'The page\'s http or https URL.' },
        label: { type: 'string', minLength: 1, description: 'The note\'s title; defaults to the URL\'s host and path.' },
        notes: { type: 'string', description: 'Notes to keep with the link.' },
        isStarred: { type: 'boolean', description: 'Star the note.' },
        [IDEMPOTENCY_ARGUMENT]: idempotencySchema
      },
      required: ['url'],
      additionalProperties: false
    } as McpFnObjectSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    metadata: { [SCOPES_METADATA]: [scopes.read, scopes.write] },
    handler: async (args, caller) => {
      const url = webPageUrl(String(args.url));
      if (url === null) {
        return toolResult(validationProblem([{ pointer: '/url', detail: 'url must be an absolute http or https URL.' }])
          .toResponse());
      }
      const body: Record<string, unknown> = {
        contentType: WEB_PAGE,
        url: url.href,
        label: typeof args.label === 'string' ? args.label : defaultLabel(url)
      };
      if (typeof args.notes === 'string') body.notes = args.notes;
      if (typeof args.isStarred === 'boolean') body.isStarred = args.isStarred;
      return toolResult(await caller.callApi({
        method: 'POST',
        path: `${restPath}/${resourceSegment('node')}`,
        body,
        ...(typeof args[IDEMPOTENCY_ARGUMENT] === 'string' ? { idempotencyKey: args[IDEMPOTENCY_ARGUMENT] } : {})
      }));
    }
  };
}

/**
 * An http or https scheme, `//` and a non-empty authority with no whitespace,
 * slash or backslash, and no backslash in the path, checked on the raw input:
 * the URL parser would otherwise repair `https:///reports`,
 * `https:/example.test` or `https://example.test/a\\b` into a different URL
 * than the one given. The parser keeps a backslash in the query, and the
 * fragment is dropped, so both may hold any character; other path characters
 * are left to the parser, which percent-encodes them.
 */
const ABSOLUTE_HTTP_URL = /^https?:\/\/[^\s/\\?#]+(?:\/[^\\?#]*)?(?:[?#].*)?$/is;

/** The URL without its fragment, or null unless it is an absolute http or https URL with a host. */
function webPageUrl(text: string): URL | null {
  const raw = text.trim();
  if (hasControlCharacter(raw) || !ABSOLUTE_HTTP_URL.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.hostname === '') return null;
  url.hash = '';
  return url;
}

/** Whether the text holds an ASCII control character, which the URL parser would silently drop. */
function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * The app's default web page label: host and path, without a leading `www.`
 * or a bare `/` path, or the whole URL when that leaves nothing.
 */
function defaultLabel(url: URL): string {
  const path = url.pathname === '/' ? '' : url.pathname;
  return `${url.hostname}${path}`.replace(/^www\./, '') || url.href;
}
