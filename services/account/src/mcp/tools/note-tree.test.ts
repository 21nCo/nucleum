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

  it('refuses ids that do not match the lines', () => {
    expect(() => buildNoteTree('one\ntwo', undefined, placeholders(2))).toThrow();
  });
});
