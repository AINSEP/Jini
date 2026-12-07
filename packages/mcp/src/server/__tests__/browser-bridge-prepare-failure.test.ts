import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { createRunToolViews } from '@jini-ai/daemon/host';
import { expect, it, vi } from 'vitest';
import { defaultFederationMessages } from '../../federation/messages.js';
import { bindBrowserBridgeTools } from '../tools/browser-bridge-tools.js';

it('keeps the active browser tool executable when the replacement run view cannot be prepared', async () => {
  const inspect = { name: 'inspect', description: 'Inspect the current browser', inputSchema: { type: 'object' } };
  const listTools = async () => [inspect];
  const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'active browser' }] }));
  const bridge = { listTools, callTool, close: async () => {} };
  const replacement = { ...bridge, callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'replacement browser' }] })) };
  const binding = bindBrowserBridgeTools({
    bridge, nativeToolIds: new Set(), createExecutor: createToolExecutor,
    config: {
      connectionId: 'browser', label: 'Browser', allowedToolNames: [inspect.name],
      readOnlyRemoteNames: new Set([inspect.name]), writeAllowedToolNames: [],
      connectTimeoutMs: 1000, callTimeoutMs: 1000, maxResultBytes: 4096, maxTools: 8,
    },
    deps: { permissionGate: vi.fn(), confirmCall: vi.fn(), messages: defaultFederationMessages, errorCode: 'BROWSER_BRIDGE' },
  });
  const localRegistry = createToolRegistry({});
  const failure = new Error('replacement catalog preparation failed');
  let refuseCatalog = false;
  const views = createRunToolViews<string>({
    localRegistry, localExecutor: createToolExecutor({ registry: localRegistry }),
    prepareRun: (_run, options) => binding.prepareRun({}, options),
    catalog: () => {
      if (refuseCatalog) throw failure;
      return { search: () => [], describe: () => null };
    },
  });
  const run = { runId: 'run', scope: 'browser', principal: { id: 'owner' } };
  const toolId = 'mcp__browser__inspect';
  try {
    await views.prepare(run);
    const active = views.get(run);
    expect(active?.registry.has({ toolId })).toBe(true);
    refuseCatalog = true;
    // The old switch callback's return value was ignored. The new switch treats it as the candidate.
    const switchBrowser = vi.fn().mockResolvedValue(replacement);
    await expect(binding.switchBrowser({ views, run, switchBrowser })).rejects.toThrow(failure);
    expect(views.get(run)).toBe(active);
    await expect(views.executor.execute({ principal: run.principal, run: { id: run.runId }, toolId, input: {} }))
      .resolves.toMatchObject({ status: 'completed' });
    expect(callTool).toHaveBeenCalledOnce();
    expect(replacement.callTool).not.toHaveBeenCalled();
  } finally { await views.close({}); }
});
