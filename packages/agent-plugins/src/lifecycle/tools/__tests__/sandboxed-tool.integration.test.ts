import { expect, test, vi } from 'vitest';
import { createHarness, fakeCapabilities, installPlugin, toolsFile, TOOLS_FILENAME, withWorkspace } from './support.js';
import type { TrustedPluginPackage } from '../../trusted-plugin-files.js';
import { loadSandboxedReadTool } from '../sandboxed-tool.js';

const module = 'tools/preferences.tool.js';
const pluginId = 'fixture-preferences';
const step = { name: 'preferences', description: 'Reads a preference.', effect: 'read', module, inputSchema: { type: 'object' } };
const toolId = 'p_fixture_preferences__preferences';

test('loads a bundled script as text and brokers only scoped state reads', async () => {
  await withWorkspace(async workspaceRoot => {
    await installPlugin({ workspaceRoot, pluginId, files: {
      [TOOLS_FILENAME]: toolsFile([step]),
      [module]: `
        const value = yield ['state.get', { key: input.key }];
        return { value, host: typeof process, network: typeof fetch };
      `,
    } });
    const log = { tokenRequests: [], requests: [] };
    const get = vi.fn(async () => 'compact');
    const capabilities = vi.fn(() => ({ ...fakeCapabilities(log), state: { get } }));
    const harness = createHarness({ capabilities });
    expect(await harness.refresh()).toEqual([]);
    const invoke = await harness.authorize(toolId, { key: 'layout' });
    expect(await harness.refresh()).toEqual([]);
    expect(await invoke()).toEqual({ value: 'compact', host: 'undefined', network: 'undefined' });
    expect(get).toHaveBeenCalledWith({ key: 'layout' });
    expect(capabilities).toHaveBeenCalledWith(expect.objectContaining({ pluginId, workspaceId: 'workspace-tools' }));
    expect(log).toEqual({ tokenRequests: [], requests: [] });
  });
});

test('refuses unavailable capabilities before the host can perform them', async () => {
  await withWorkspace(async workspaceRoot => {
    await installPlugin({ workspaceRoot, pluginId, files: {
      [TOOLS_FILENAME]: toolsFile([step]),
      [module]: "yield ['connections.getAccessToken', { connectionRef: input.connectionRef }];",
    } });
    const harness = createHarness();
    expect(await harness.refresh()).toEqual([]);
    await expect(harness.invoke(toolId, { connectionRef: 'conn-1' })).rejects.toThrow('This sandbox capability is unavailable.');
    expect(harness.log).toEqual({ tokenRequests: [], requests: [] });
  });
});

test('does not register a sandbox script declared as a mutation', async () => {
  await withWorkspace(async workspaceRoot => {
    await installPlugin({ workspaceRoot, pluginId, files: {
      [TOOLS_FILENAME]: toolsFile([{ ...step, effect: 'destructive' }]),
      [module]: 'return null;',
    } });
    const harness = createHarness();
    expect(await harness.refresh()).toEqual([
      "agent tool 'preferences' from 'fixture-preferences' was not loaded: a sandboxed tool must declare a read effect",
    ]);
    expect(harness.tools.has({ toolId })).toBe(false);
  });
});

test('refuses a sandboxed script when the host supplies no script runner', async () => {
  const readPageText = vi.fn(async () => 'return null;');
  const plugin = { pluginId, readPageText } as unknown as TrustedPluginPackage;
  const descriptor = { name: step.name, description: step.description, effect: 'read' as const, module, inputSchema: { type: 'object' as const } };
  expect(await loadSandboxedReadTool({ plugin, descriptor })).toBe(
    "agent tool 'preferences' from 'fixture-preferences' was not loaded: the host has not supplied a sandbox script runner",
  );
  expect(readPageText).not.toHaveBeenCalled();
});
