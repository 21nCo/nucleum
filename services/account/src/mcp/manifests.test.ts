import { describe, expect, it } from 'vitest';
import { interfaceApps } from '@nucleum/schema/interfaces';
import { currentManifest, readManifest } from './manifests.js';
import { IDEMPOTENCY_ARGUMENT, idempotencySchema, updateIdempotencySchema } from './tools/shared.js';

/** Every tool but the update ones that takes a repeat key, so that a new one is a reviewed change here. */
const KEYED_CREATE_TOOLS = {
  memotron: ['capture_link', 'capture_note', 'create_collection', 'create_node', 'create_property', 'create_space'],
  pointron: [
    'create_collection', 'create_event', 'create_objective', 'create_property', 'create_space', 'create_task',
    'start_focus_session'
  ],
  nucleum: [
    'capture_link', 'capture_note', 'create_collection', 'create_event', 'create_node', 'create_objective',
    'create_property', 'create_space', 'create_task', 'start_focus_session'
  ]
};

describe('checked-in MCP manifests', () => {
  it.each(interfaceApps)('match the %s server declaration (run npm run mcp:manifests after a reviewed change)', (app) => {
    expect(currentManifest(app)).toEqual(readManifest(app));
  });

  it.each(interfaceApps)('give %s create and capture tools the create key description and update tools the update one', (app) => {
    const keyed = currentManifest(app).tools.flatMap((tool) => {
      const properties = (tool.inputSchema as { properties?: Record<string, { description?: string }> }).properties;
      const key = properties?.[IDEMPOTENCY_ARGUMENT];
      return key ? [{ name: tool.name, description: key.description }] : [];
    });
    const updates = keyed.filter(({ name }) => name.startsWith('update_'));
    const creates = keyed.filter(({ name }) => !name.startsWith('update_'));
    expect(updates.length).toBeGreaterThan(0);
    expect(creates.length).toBeGreaterThan(0);
    expect(creates.map(({ name }) => name).sort()).toEqual(KEYED_CREATE_TOOLS[app]);
    for (const { description } of updates) expect(description).toBe(updateIdempotencySchema.description);
    for (const { description } of creates) expect(description).toBe(idempotencySchema.description);
  });
});
