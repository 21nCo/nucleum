import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildNoteTree, noteTreeSize } from './note-tree.js';

/**
 * The fixtures hold the node records the app's `saveMarkdownFromText` sent
 * to DataFn at `dev` 7c159c946 for each text: they were captured by running
 * the client's capture store with DataFn stubbed, with each id replaced by
 * `#<position>` (the root first, then a block per line).
 */
interface Fixture {
  name: string;
  text: string;
  title?: string;
  nodes: Record<string, unknown>[];
}

/** Pieces of editor HTML, partial tags and line breaks that the app's text rewrite treats specially. */
const HTML_PIECES = [
  '<i>', '</i>', '<b>', '</b>', '<span>', '</span>', '<div>', '</div>', '<span id="a">', '<span id="', '"', '>',
  '<br>', '<div><br></div>', '<span class="bg-aps2 px-0.5 text-b2 font-mono">',
  '<span class="bg-aps2 px-0-5 text-b2 font-mono">', '\r', '\u2028', 'y', ' '
];

/** The app's simple text rewrite (`getMarkdownSymbolPrepended` at 7c159c946), the reference for the port. */
function appSimpleTextMarkdown(body: string): string {
  return body
    .replace(/\n/g, '  \n')
    .replace(/<div><br><\/div>/g, '  \n')
    .replace(/<br>/g, '  \n')
    .replace(/<span class="bg-aps2 px-0.5 text-b2 font-mono">(.*?)<\/span>/g, '`$1`')
    .replace(/<i>(.*?)<\/i>/g, '*$1*')
    .replace(/<b>(.*?)<\/b>/g, '**$1**')
    .replace(/<span id="[^"]*">(.*?)<\/span>/g, '$1')
    .replace(/<span>(.*?)<\/span>/g, '$1')
    .replace(/<div>(.*?)<\/div>/g, '\n $1');
}

const fixtures = JSON.parse(readFileSync(new URL('./note-tree.fixtures.json', import.meta.url), 'utf8')) as Fixture[];
const placeholders = (count: number) => Array.from({ length: count }, (_, index) => `#${index}`);

describe('buildNoteTree', () => {
  it.each(fixtures.map((fixture) => [fixture.name, fixture] as const))(
    'builds the tree the app builds: %s', (_, fixture) => {
      const size = noteTreeSize(fixture.text);
      expect(size).toBe(fixture.nodes.length);
      const built = buildNoteTree(fixture.text, fixture.title, placeholders(size));
      // As stored: JSON leaves out what the app left undefined.
      expect(JSON.parse(JSON.stringify(built))).toEqual(fixture.nodes);
    });

  it('puts the root first and every block after its parent', () => {
    for (const fixture of fixtures as Fixture[]) {
      const built = buildNoteTree(fixture.text, fixture.title, placeholders(noteTreeSize(fixture.text)));
      expect(built[0]).toMatchObject({ id: '#0', contentType: 'NODULAR_MARKDOWN' });
      built.slice(1).forEach((node, index) => {
        expect(built.findIndex((entry) => entry.id === node.parent), fixture.name).toBeLessThan(index + 1);
      });
    }
  });

  it('rewrites editor HTML in a text line as the app does, for any mix of its tags', () => {
    // A seeded generator, so a failure names a line that reproduces it.
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % limit;
    };
    for (let round = 0; round < 3_000; round += 1) {
      const line = `x${Array.from({ length: 1 + random(14) }, () => HTML_PIECES[random(HTML_PIECES.length)]).join('')}`;
      const [, block] = buildNoteTree(line, undefined, placeholders(2));
      expect(block.body, JSON.stringify(line)).toBe(appSimpleTextMarkdown(line));
    }
  });

  it('rewrites a line of unclosed tags in linear time', () => {
    for (const tag of ['<i>', '<b>', '<div>', '<span>', '<span id="a">']) {
      const line = `x${tag.repeat(Math.floor(65_535 / tag.length))}`;
      const started = performance.now();
      const [, block] = buildNoteTree(line, undefined, placeholders(2));
      // The app's lazy patterns take hundreds of milliseconds here.
      expect(performance.now() - started, tag).toBeLessThan(100);
      expect(block.body).toBe(line);
    }
  });

  it('refuses ids that do not match the lines', () => {
    expect(() => buildNoteTree('one\ntwo', undefined, placeholders(2))).toThrow();
  });
});
