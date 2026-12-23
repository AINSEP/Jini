import { expect, test, vi } from 'vitest';
import { listToolIdsHiddenForScope } from '../scope-hidden-tools.js';

const tools = {
  workspaceRoot: '/workspace',
  sources: [{ id: 'skill-a', pluginId: 'weather' }, { id: 'skill-b', pluginId: 'notes' }],
  descriptors: [{ id: 'mcp-a', metadata: { mcpSource: { pluginId: 'weather' } } }, { id: 'native', metadata: {} }],
  owned: [{ toolId: 'run-a', pluginId: 'weather' }],
};
const activations = { readScopeDisabledPlugins: async () => new Set(['weather']) };

test('hides only the tools of plugins the scope switched off, and nothing without a scope', async () => {
  await expect(listToolIdsHiddenForScope({ ...tools, activations, pluginScope: 'app-a' }))
    .resolves.toEqual(new Set(['skill-a', 'skill-a__memory_read', 'skill-a__memory_write', 'mcp-a', 'run-a']));
  await expect(listToolIdsHiddenForScope({ ...tools, activations, pluginScope: undefined })).resolves.toEqual(new Set());
});

test('hides every plugin tool and warns when the scope record cannot be read', async () => {
  const warn = vi.fn();
  const broken = { readScopeDisabledPlugins: async (): Promise<ReadonlySet<string>> => { throw new Error('unreadable'); } };
  const hidden = await listToolIdsHiddenForScope({ ...tools, activations: broken, pluginScope: 'app-a' }, { logger: { warn } });

  expect(hidden.has('skill-b')).toBe(true);
  expect(hidden.has('native')).toBe(false);
  expect(warn).toHaveBeenCalledTimes(1);
});
