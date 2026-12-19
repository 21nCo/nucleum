/**
 * Server port of the app's markdown capture: the node tree
 * `saveMarkdownFromText` (`client/features/memory/capture/capture.store.ts`)
 * builds from text and `insertCapturedNodes` stores, through `textToMdBlocks`,
 * `performEscShortcuts`, `extractStructureForChildren` and
 * `extractRootStructure` (`client/features/memory/markdown/markdown.utils.ts`)
 * and `generateMarkdownText` and `resolveHeadingParent`
 * (`client/features/memory/node/node.utils.ts`), as of `dev` 7c159c946.
 * `services/` may not import `client/`, so the logic is copied, quirks
 * included: the committed fixtures `note-tree.fixtures.json` hold the trees
 * the app builds, and a change here must keep matching them.
 */

type Row = Record<string, unknown>;

/** The content type of a captured note's root node. */
export const NODULAR_MARKDOWN = 'NODULAR_MARKDOWN';
const SIMPLE_TEXT = 'SIMPLE_TEXT';
const QUOTE = 'QUOTE';
const CALLOUT = 'CALLOUT';
const CODE = 'CODE';
const DIVIDER = 'DIVIDER';
const DOUBLE_DIVIDER = 'DOUBLE_DIVIDER';
const LIST = 'LIST';
const ORDERED_LIST = 'ORDERED_LIST';
const CHECKLIST = 'CHECKLIST';
const HEADINGS = ['HEADING1', 'HEADING2', 'HEADING3', 'HEADING4', 'HEADING5'];
/** The app's `hierarchyFactorLimit`: headings of this level or above can be root blocks. */
const HIERARCHY_FACTOR_LIMIT = 5;

interface LineShortcut {
  shortcut: string | RegExp;
  type: string;
  /** Matched after leading whitespace, which sets the block's indent. */
  indentable?: boolean;
  isChecked?: boolean;
}

/**
 * The line shortcuts `performEscShortcuts` recognises in a note
 * (`NodeType.NODULAR_MARKDOWN`), in its order: the last one a line matches
 * wins. A line matching none becomes a `SIMPLE_TEXT` block; a line that is
 * exactly `---` or `===` becomes a `DIVIDER` or `DOUBLE_DIVIDER` block with
 * an empty body (see `performEscShortcuts`).
 */
const LINE_SHORTCUTS: readonly LineShortcut[] = [
  { shortcut: '# ', type: 'HEADING1' },
  { shortcut: '## ', type: 'HEADING2' },
  { shortcut: '### ', type: 'HEADING3' },
  { shortcut: '#### ', type: 'HEADING4' },
  { shortcut: '" ', type: QUOTE },
  { shortcut: '“ ', type: QUOTE },
  { shortcut: '> ', type: QUOTE },
  { shortcut: '&gt; ', type: QUOTE },
  { shortcut: '! ', type: CALLOUT },
  { shortcut: '```', type: CODE },
  { shortcut: '* ', type: LIST, indentable: true },
  { shortcut: '- ', type: LIST, indentable: true },
  { shortcut: '+ ', type: CHECKLIST, indentable: true },
  { shortcut: '[ ] ', type: CHECKLIST, indentable: true },
  { shortcut: '[] ', type: CHECKLIST, indentable: true },
  { shortcut: '[x] ', type: CHECKLIST, indentable: true, isChecked: true },
  { shortcut: '- [ ]  ', type: CHECKLIST, indentable: true },
  { shortcut: '- [x]  ', type: CHECKLIST, indentable: true, isChecked: true },
  { shortcut: /^\d+\.\s.*/, type: ORDERED_LIST, indentable: true }
];

interface LineMatch {
  shortcut: string;
  type: string;
  indentLevel?: number;
  isFullReplace?: boolean;
  listOrder?: number;
  isChecked?: boolean;
}

interface Block {
  id: string;
  contentType: string;
  body: unknown;
  label?: string;
}

interface Structure {
  id: string;
  factor: number;
  children: string[];
}

/** How many records the note tree of `text` holds: its root and a block per line. */
export function noteTreeSize(text: string): number {
  return text.split('\n').length + 1;
}

/**
 * The records `saveMarkdownFromText(text, title)` stores, given their ids:
 * `ids[0]` for the `NODULAR_MARKDOWN` root and `ids[i + 1]` for the block of
 * line `i`. The root comes first and every block after its parent. The root
 * gets no collections: the app's current-view collections have no server
 * equivalent. Each block's `parent` and `parentPath` are what
 * `insertCapturedNodes` derives from its `mdParent`.
 */
export function buildNoteTree(text: string, title: string | undefined, ids: readonly string[]): Row[] {
  const lines = text.split('\n');
  if (ids.length !== lines.length + 1) throw new Error('A note tree needs an id for its root and each line.');
  const [rootId, ...blockIds] = ids;
  const blocks = lines.map((line, index) => lineBlock(blockIds[index], line));
  const structure = extractStructureForChildren(blocks);
  const rootStructure = extractRootStructure(structure, HIERARCHY_FACTOR_LIMIT);
  const rootBlocks = blocks.filter((block) => rootStructure.some((item) => item.id === block.id));
  const records: Row[] = [{
    id: rootId,
    label: title ?? lines[0].trim().slice(0, 100),
    body: '',
    text: generateMarkdownText(rootBlocks),
    mdChildOrder: rootStructure.map((item) => item.id),
    contentType: NODULAR_MARKDOWN,
    metaType: ''
  }];
  for (const item of structure) {
    const block = blocks.find((entry) => entry.id === item.id);
    const mdParent = block && HEADINGS.includes(block.contentType)
      ? resolveHeadingParent(item.id, structure, [rootId])
      : [rootId];
    const text = item.children.length > 0
      ? generateMarkdownText(blocks.filter((entry) => item.children.includes(entry.id)))
      : '';
    records.push({
      id: item.id,
      contentType: block?.contentType ?? SIMPLE_TEXT,
      body: block?.body,
      label: block?.label ?? '',
      text,
      creationContext: rootId,
      mdChildOrder: item.children,
      mdParent,
      metaType: '',
      parent: mdParent[mdParent.length - 1],
      parentPath: mdParent.join('-')
    });
  }
  return records.map((record) => wellFormed(record) as Row);
}

/**
 * A value with every lone UTF-16 surrogate in its strings replaced by U+FFFD,
 * as `String.prototype.toWellFormed` does. The app's 100-unit label slice can
 * split a surrogate pair, and input text can hold a lone one; the sync
 * database stores U+FFFD for either, so the records are built that way and
 * the write's check compares them with what it stored.
 */
function wellFormed(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(LONE_SURROGATE, '\uFFFD');
  if (Array.isArray(value)) return value.map(wellFormed);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, wellFormed(entry)]));
  }
  return value;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * `performEscShortcuts(NodeType.NODULAR_MARKDOWN, text)`. A line that
 * matches no shortcut is a divider only when it holds nothing else.
 */
function performEscShortcuts(text: string): LineMatch | null {
  const indentLevel = indentationLevel(text);
  const trimmed = text.trimStart();
  let found = null as LineMatch | null;
  for (const { shortcut, type, indentable, isChecked } of LINE_SHORTCUTS) {
    if (shortcut instanceof RegExp) {
      if (shortcut.test(trimmed)) {
        const matched = /^\d+\.\s/.exec(trimmed)?.[0] ?? '';
        found = {
          shortcut: matched,
          type,
          indentLevel,
          listOrder: Number.parseInt(/^\d+/.exec(matched)?.[0] ?? '1', 10),
          isChecked: found?.isChecked
        };
      }
    } else if ((indentable ? trimmed : text).startsWith(shortcut)) {
      found = { shortcut, type, indentLevel, listOrder: found?.listOrder, isChecked: isChecked ?? false };
    }
  }
  if (found?.shortcut) return found;
  if (text === '---') return { shortcut: text, type: DIVIDER, isFullReplace: true };
  if (text === '===') return { shortcut: text, type: DOUBLE_DIVIDER, isFullReplace: true };
  return null;
}

/** Tabs, plus whole groups of four other leading whitespace characters. */
function indentationLevel(text: string): number {
  const leading = /^(\s*)/.exec(text)?.[1] ?? '';
  const tabs = (leading.match(/\t/g) ?? []).length;
  return tabs + Math.floor(leading.replace(/\t/g, '').length / 4);
}

/**
 * One line's block, as `textToMdBlocks` builds it. An indented, numbered or
 * checked item spreads those fields over the default body as the app does;
 * the ones left undefined are dropped, as JSON would drop them.
 */
function lineBlock(id: string, line: string): Block {
  const found = performEscShortcuts(line);
  if (!found) return { id, contentType: SIMPLE_TEXT, body: line };
  const { shortcut, type, isFullReplace, indentLevel, listOrder, isChecked } = found;
  if (isFullReplace && (type === DIVIDER || type === DOUBLE_DIVIDER)) return createBlock(id, type, '');
  const rest = line.replace(shortcut, '');
  if (HEADINGS.includes(type)) return createBlock(id, type, rest, rest);
  if (type === SIMPLE_TEXT || type === QUOTE) return createBlock(id, type, rest);
  if (indentLevel || listOrder || isChecked) {
    const body: Row = { ...defaultBody(type, rest.trimStart()) as Row, indent: indentLevel, order: listOrder, checked: isChecked };
    return createBlock(id, type, Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)));
  }
  return createBlock(id, type, defaultBody(type, rest));
}

/** `resolveDefaultBodyForBlock`. */
function defaultBody(type: string, text: string): unknown {
  switch (type) {
    case LIST:
    case ORDERED_LIST:
    case CHECKLIST:
      return { indent: 0, text, order: 1 };
    case SIMPLE_TEXT:
      return text;
    default:
      return { text };
  }
}

/** A block with a label only when the label is not empty. */
function createBlock(id: string, contentType: string, body: unknown, label?: string): Block {
  return label ? { id, contentType, body, label } : { id, contentType, body };
}

/** A heading's level, or 100 for any other block. */
function headingFactor(type: string): number {
  const level = HEADINGS.indexOf(type);
  return level === -1 ? 100 : level + 1;
}

/** `extractStructureForChildren`: each heading takes the blocks after it up to the next heading of its level or above. */
function extractStructureForChildren(blocks: readonly Block[]): Structure[] {
  const structure: Structure[] = blocks.map((block) => ({ id: block.id, factor: headingFactor(block.contentType), children: [] }));
  let leftovers = [...structure];
  for (const level of [5, 4, 3, 2, 1]) {
    for (const block of leftovers.filter((entry) => entry.factor === level)) {
      const index = leftovers.findIndex((entry) => entry.id === block.id);
      const stop = leftovers.findIndex((entry, position) => position > index && entry.factor <= block.factor);
      block.children = (stop === -1 ? leftovers.slice(index + 1) : leftovers.slice(index + 1, stop)).map((entry) => entry.id);
      leftovers = leftovers.filter((entry) => !block.children.includes(entry.id));
    }
  }
  return structure;
}

/** `extractRootStructure`: the blocks before the first heading, and headings no deeper than any root block before them. */
function extractRootStructure(structure: readonly Structure[], factorLimit: number): Structure[] {
  const root: Structure[] = [];
  let firstHeadingHit = false;
  for (const block of structure) {
    if (!firstHeadingHit && block.factor <= factorLimit) {
      firstHeadingHit = true;
      root.push(block);
    } else if (!firstHeadingHit) {
      root.push(block);
    } else if (block.factor <= factorLimit && block.factor <= Math.min(...root.map((entry) => entry.factor))) {
      root.push(block);
    }
  }
  return root;
}

/** `resolveHeadingParent`: the scope, then the nearest earlier heading of each shallower level, shallowest first. */
function resolveHeadingParent(id: string, structure: readonly Structure[], scopedParent: string[]): string[] {
  const position = structure.findIndex((entry) => entry.id === id);
  const factor = structure[position]?.factor;
  const nearest = new Map<number, string>();
  for (const entry of structure.slice(0, position).reverse()) {
    if (factor !== undefined && entry.factor < factor && !nearest.has(entry.factor)) nearest.set(entry.factor, entry.id);
  }
  return [...scopedParent, ...[...nearest].sort(([a], [b]) => a - b).map(([, entry]) => entry)];
}

/**
 * `generateMarkdownText`: the blocks as markdown lines, code blocks left out.
 * Like the app it rewrites each simple text block's body to markdown in
 * place, and the stored block keeps the rewritten body.
 */
function generateMarkdownText(blocks: readonly Block[]): string {
  return blocks.filter((block) => block.contentType !== CODE).map(markdownLine).join('\n');
}

/** `getMarkdownSymbolPrepended`. Like the app, it writes each divider as the other's shortcut. */
function markdownLine(block: Block): string {
  const text = (block.body as { text?: unknown } | null)?.text;
  switch (block.contentType) {
    case SIMPLE_TEXT:
      block.body = simpleTextMarkdown(String(block.body));
      return block.body as string;
    case 'HEADING1':
    case 'HEADING2':
    case 'HEADING3':
    case 'HEADING4':
    case 'HEADING5':
      return `${'#'.repeat(headingFactor(block.contentType))} ${block.label ?? String(block.body)}`;
    case DOUBLE_DIVIDER:
      return '---';
    case DIVIDER:
      return '===';
    case QUOTE:
      return `> ${String(block.body)}`;
    case LIST:
    case ORDERED_LIST:
    case CHECKLIST:
      return `- ${String(text)}`;
    case CALLOUT:
      return String(text);
    default:
      return '';
  }
}

/**
 * The app's rewrite of editor HTML in a simple text block to markdown: its
 * `.replace(/<open>(.*?)<\/close>/g, ...)` steps, in its order.
 */
function simpleTextMarkdown(body: string): string {
  let markdown = body
    .replace(/\n/g, '  \n')
    .replace(/<div><br><\/div>/g, '  \n')
    .replace(/<br>/g, '  \n');
  markdown = replaceEnclosed(markdown, /<span class="bg-aps2 px-0.5 text-b2 font-mono">/, '</span>', (inner) => `\`${inner}\``);
  markdown = replaceEnclosed(markdown, /<i>/, '</i>', (inner) => `*${inner}*`);
  markdown = replaceEnclosed(markdown, /<b>/, '</b>', (inner) => `**${inner}**`);
  markdown = replaceEnclosed(markdown, /<span id="[^"]*">/, '</span>', (inner) => inner);
  markdown = replaceEnclosed(markdown, /<span>/, '</span>', (inner) => inner);
  return replaceEnclosed(markdown, /<div>/, '</div>', (inner) => `\n ${inner}`);
}

/** What `.` leaves out in a regular expression without the `s` flag. */
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/g;

/**
 * `text.replace(/<open>(.*?)<close>/g, (_, inner) => wrap(inner))` for a
 * literal `close`, in time linear in the text: the lazy pattern rescans the
 * rest of the line for every opening tag it cannot close, which is quadratic.
 * As there, each opening tag pairs with the first `close` after it unless a
 * line ends between them, and the search resumes after the replaced pair.
 * When an opening tag has no `close` after it, no later one has either, so
 * the scan stops.
 */
function replaceEnclosed(text: string, open: RegExp, close: string, wrap: (inner: string) => string): string {
  const opens = new RegExp(open.source, 'g');
  const nextClose = nextFrom((from) => text.indexOf(close, from));
  const nextBreak = nextFrom((from) => {
    LINE_TERMINATOR.lastIndex = from;
    return LINE_TERMINATOR.exec(text)?.index ?? -1;
  });
  let replaced = '';
  let copied = 0;
  for (let match = opens.exec(text); match !== null; match = opens.exec(text)) {
    const innerStart = match.index + match[0].length;
    const end = nextClose(innerStart);
    if (end === -1) break;
    const lineBreak = nextBreak(innerStart);
    if (lineBreak !== -1 && lineBreak < end) {
      opens.lastIndex = match.index + 1;
      continue;
    }
    replaced += text.slice(copied, match.index) + wrap(text.slice(innerStart, end));
    copied = end + close.length;
    opens.lastIndex = copied;
  }
  return replaced + text.slice(copied);
}

/**
 * Caches `find(from)`, the first index at or after `from` of something, so
 * that asking again from a later point before that index costs nothing.
 */
function nextFrom(find: (from: number) => number): (from: number) => number {
  let searchedFrom = Number.POSITIVE_INFINITY;
  let found = -1;
  return (from) => {
    if (from < searchedFrom || (found !== -1 && found < from)) {
      searchedFrom = from;
      found = find(from);
    }
    return found;
  };
}
