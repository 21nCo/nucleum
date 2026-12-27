import { structuredResult, type McpFnObjectSchema, type McpFnToolDefinition } from '@mcpfn/core';
import { interfaceContract, type InterfaceApp } from '@nucleum/schema/interfaces';
import { validationProblem, type ApiFieldError } from '../../api/problem.js';
import { MAX_BODY_BYTES } from '../../api/limits.js';
import { MAX_RECORD_SET, type RecordSetWrite } from '../../api/router.js';
import { buildNoteTree, noteTreeSize } from './note-tree.js';
import {
  IDEMPOTENCY_ARGUMENT,
  SCOPES_METADATA,
  idempotencySchema,
  toolResult,
  type McpCaller
} from './shared.js';

const MAX_TITLE_LENGTH = 1_024;
const MAX_JSON_BYTES_PER_CHARACTER = 12;
/** Reserves space for a fully escaped title, idempotency key and JSON-RPC envelope. */
const REQUEST_OVERHEAD_BYTES = MAX_TITLE_LENGTH * MAX_JSON_BYTES_PER_CHARACTER + 255 * 6 + 1_024;
const MAX_TEXT_LENGTH = Math.floor((MAX_BODY_BYTES - REQUEST_OVERHEAD_BYTES) / MAX_JSON_BYTES_PER_CHARACTER);
/** The most lines a note holds: one record per line beside its root fits one v1 record-set write. */
const MAX_LINES = MAX_RECORD_SET - 1;

/** What `captureNote` stores. */
export interface CaptureNoteInput {
  /** Markdown text: each line becomes a block node. */
  text: string;
  /** The note's label; defaults to the first line, trimmed to 100 characters. */
  title?: string;
  idempotencyKey?: string;
}

/** Stores a record set as the caller: `createRecordSet` bound to the app, its services and the request. */
export type RecordSetWriter = (write: RecordSetWrite) => Promise<Response>;

/**
 * Captures markdown text as a note, as the app's markdown capture does: one
 * `NODULAR_MARKDOWN` root node and a block node per line, built by
 * `buildNoteTree` and stored by `write` in one v1 record-set write (scoped
 * to the `capture_note` operation for idempotency). Answers that write's
 * response, `{ data: [root, ...blocks] }` with status 201, or a 422
 * `validation_failed` problem for input it refuses before writing.
 */
export async function captureNote(write: RecordSetWriter, input: CaptureNoteInput): Promise<Response> {
  const errors = inputErrors(input);
  if (errors.length > 0) return validationProblem(errors).toResponse();
  const { text, title, idempotencyKey } = input;
  return write({
    resource: 'node',
    operation: 'capture_note',
    body: { text, ...(title === undefined ? {} : { title }) },
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    size: noteTreeSize(text),
    build: (ids) => buildNoteTree(text, title, ids)
  });
}

/** The NUL character, which the sync database cannot store in text. */
const NUL = '\u0000';

/**
 * The field errors of `captureNote`'s input, checked before anything is
 * written: text or a title the note could not be stored with answers 422
 * here rather than failing inside the write.
 */
function inputErrors({ text, title }: CaptureNoteInput): ApiFieldError[] {
  const errors: ApiFieldError[] = [];
  if (typeof text !== 'string' || text.trim() === '') {
    errors.push({ pointer: '/text', detail: 'text must hold some text.' });
  } else if (text.includes(NUL)) {
    errors.push({ pointer: '/text', detail: 'text may not hold the NUL character (U+0000).' });
  } else if ([...text].length > MAX_TEXT_LENGTH) {
    errors.push({ pointer: '/text', detail: `text may hold at most ${MAX_TEXT_LENGTH} characters.` });
  } else if (noteTreeSize(text) - 1 > MAX_LINES) {
    errors.push({ pointer: '/text', detail: `text may hold at most ${MAX_LINES} lines.` });
  }
  if (title !== undefined && (typeof title !== 'string' || title.length === 0 || title.length > MAX_TITLE_LENGTH)) {
    errors.push({ pointer: '/title', detail: `title must hold 1 to ${MAX_TITLE_LENGTH} characters.` });
  } else if (title?.includes(NUL)) {
    errors.push({ pointer: '/title', detail: 'title may not hold the NUL character (U+0000).' });
  }
  return errors;
}

/**
 * The `capture_note` tool, served by the apps that expose nodes (Memotron
 * and Nucleum): saves markdown text as a note through `captureNote`, and
 * answers the stored root as `note` and its blocks, in line order, as
 * `blocks`. A repeat with the same `idempotencyKey` and arguments returns
 * the first note without writing again.
 */
export function captureNoteTool(app: InterfaceApp): McpFnToolDefinition<McpCaller> {
  const { scopes } = interfaceContract[app];
  return {
    name: 'capture_note',
    title: 'Capture a note',
    description:
      'Saves markdown text as a note, as the app\'s markdown capture does: a `NODULAR_MARKDOWN` node holding a ' +
      'block node per line. Lines starting with `#` to `####` and a space are headings, which hold the lines ' +
      'below them; `>`, `"` or `“` and a space quotes; `!` and a space callouts; three backticks code; `-` or `*` and ' +
      'a space list items; `+`, `[ ]`, `[]` or `[x]` and a space, or `- [ ]` or `- [x]` and two spaces, checklist ' +
      'items; `1.` and a space numbered items; a line of only `---` or `===` a divider; any other line text. ' +
      `\`text\` may hold ${MAX_LINES} lines. The whole JSON-RPC request, including the envelope and all arguments, must fit in ${MAX_BODY_BYTES} UTF-8 bytes. ` +
      '`title` defaults to the first line, cut to 100 characters. ' +
      'Returns `{ note, blocks }`: the note node and its block nodes in line order. ' +
      `Requires ${scopes.write}${app === 'nucleum' ? '' : ' (or nucleum)'}. ` +
      `Pass \`${IDEMPOTENCY_ARGUMENT}\` to make retries safe.`,
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: MAX_TEXT_LENGTH, description: 'The note as markdown text.' },
        title: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_TITLE_LENGTH,
          description: 'The note\'s title; defaults to the first line of the text.'
        },
        [IDEMPOTENCY_ARGUMENT]: idempotencySchema
      },
      required: ['text'],
      additionalProperties: false
    } as McpFnObjectSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    metadata: { [SCOPES_METADATA]: [scopes.read, scopes.write] },
    handler: async (args, caller) => {
      const response = await captureNote((write) => caller.createRecordSet(write), {
        text: String(args.text),
        ...(typeof args.title === 'string' ? { title: args.title } : {}),
        ...(typeof args[IDEMPOTENCY_ARGUMENT] === 'string' ? { idempotencyKey: args[IDEMPOTENCY_ARGUMENT] } : {})
      });
      if (!response.ok) return toolResult(response);
      const { data } = await response.json() as { data: Record<string, unknown>[] };
      return structuredResult({ note: data[0], blocks: data.slice(1) });
    }
  };
}
