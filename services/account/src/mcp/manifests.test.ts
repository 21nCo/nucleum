import { describe, expect, it } from 'vitest';
import { interfaceApps } from '@nucleum/schema/interfaces';
import { currentManifest, readManifest } from './manifests.js';
import { IDEMPOTENCY_ARGUMENT, idempotencySchema, updateIdempotencySchema } from './tools/shared.js';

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
    for (const { name } of creates) expect(name).toMatch(/^(create|capture)_/);
    for (const { description } of updates) expect(description).toBe(updateIdempotencySchema.description);
    for (const { description } of creates) expect(description).toBe(idempotencySchema.description);
  });
});
