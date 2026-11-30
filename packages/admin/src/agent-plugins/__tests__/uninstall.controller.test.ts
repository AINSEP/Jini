import { describe, expect, it } from 'vitest';
import { createAgentPluginsController } from '../controllers/agent-plugins.controller.js';
import { createMemoryAgentPluginsApi } from '../adapters/memory.js';
import { agentPluginSummary } from '../rules.js';
import type { AgentPluginSummary, AgentPluginUninstallPreview } from '../models.js';
import type { AgentPluginsApiPort, AgentPluginsLifecyclePort } from '../ports.js';

const added: AgentPluginSummary = {
  pluginId: 'extra-skills', version: '1', description: null, keywords: [], skills: [],
  mcpServerIds: [], enabled: true, origin: 'operator-installed',
};
const bundled: AgentPluginSummary = { ...added, pluginId: 'bundled', origin: 'bundled' };
const preview: AgentPluginUninstallPreview = { pluginId: added.pluginId, versions: ['1'], archiveDigests: ['a'.repeat(64)] };
const permissions = ['admin.plugins.read', 'admin.plugins.enable'];
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}
function setup(options: { rows?: AgentPluginSummary[]; grants?: string[]; lifecycle?: Partial<AgentPluginsLifecyclePort> } = {}) {
  const calls: unknown[] = [];
  const removed = new Set<string>();
  const memory = createMemoryAgentPluginsApi({ plugins: options.rows ?? [added, bundled] });
  const lifecycle: AgentPluginsLifecyclePort = {
    previewUninstall: async input => { calls.push(['preview', input]); return preview; },
    uninstall: async input => { calls.push(['uninstall', input]); removed.add(input.pluginId); return { pluginId: added.pluginId, removedDigests: preview.archiveDigests }; },
    ...options.lifecycle,
  };
  const api: AgentPluginsApiPort = { ...memory, list: async () => (await memory.list({})).filter(row => !removed.has(row.pluginId)), lifecycle };
  return { calls, api, c: createAgentPluginsController({ api, permissions: options.grants ?? permissions }) };
}

describe('confirmed Agent Plugin uninstall', () => {
  it('projects origin and lifecycle refusals without projecting private host fields', () => {
    const row = { ...added, providerPlugin: 'provider', requiredBy: ['dependent'], hostOk: false, missingRequires: ['storage'], packageRoot: '/private', token: 'secret' };
    const result = agentPluginSummary({ row });
    expect(result).toEqual({ ...added, providerPlugin: 'provider', requiredBy: ['dependent'], hostOk: false, missingRequires: ['storage'] });
    row.requiredBy.push('later');
    expect(result.requiredBy).toEqual(['dependent']);
    expect(Object.isFrozen(result.requiredBy)).toBe(true);
  });

  it('previews without mutation, cancels without deletion, and uninstalls exactly the confirmed archives', async () => {
    const { c, calls } = setup(); await c.load({});
    await c.requestUninstall({ pluginId: added.pluginId });
    expect(calls).toEqual([['preview', { pluginId: added.pluginId }]]);
    const consent = c.getSnapshot().pendingUninstall;
    expect(Object.isFrozen(consent)).toBe(true);
    expect(Object.isFrozen(consent?.preview)).toBe(true);
    expect(Object.isFrozen(consent?.preview?.archiveDigests)).toBe(true);
    expect(Object.isFrozen(consent?.preview?.versions)).toBe(true);
    expect(c.getSnapshot().plugins?.map(p => p.pluginId)).toEqual(['extra-skills', 'bundled']);
    c.cancelUninstall({}); expect(c.getSnapshot().pendingUninstall).toBeNull();
    await c.requestUninstall({ pluginId: added.pluginId });
    expect(await c.confirmUninstall({})).toBe(true);
    expect(calls).toEqual([['preview', { pluginId: added.pluginId }], ['preview', { pluginId: added.pluginId }],
      ['uninstall', { pluginId: added.pluginId, confirmedPreview: preview, deleteMemory: false }]]);
    expect(c.getSnapshot().plugins?.map(p => p.pluginId)).toEqual(['bundled']);
    expect(c.getSnapshot().pendingUninstall).toBeNull();
    await c.load({}); expect(c.getSnapshot().plugins?.map(p => p.pluginId)).toEqual(['bundled']);
  });

  it('sends memory deletion only after an explicit choice and resets that choice for another preview', async () => {
    const { c, calls } = setup(); await c.load({});
    await c.requestUninstall({ pluginId: added.pluginId }); c.setDeleteMemory({ checked: true });
    c.cancelUninstall({}); await c.requestUninstall({ pluginId: added.pluginId });
    expect(c.getSnapshot().pendingUninstall?.deleteMemory).toBe(false);
    c.setDeleteMemory({ checked: true }); await c.confirmUninstall({});
    expect(calls.at(-1)).toEqual(['uninstall', { pluginId: added.pluginId, confirmedPreview: preview, deleteMemory: true }]);
  });

  it.each([
    { row: bundled, grants: permissions }, { row: { pluginId: added.pluginId, version: '1', description: null, keywords: [], skills: [], mcpServerIds: [], enabled: true }, grants: permissions },
    { row: { ...added, providerPlugin: 'provider' }, grants: permissions },
    { row: { ...added, requiredBy: ['dependent'] }, grants: permissions },
    { row: added, grants: ['admin.plugins.read'] }, { row: added, grants: ['admin.plugins.enable'] },
  ])('refuses a preview for guarded row/grants %#', async ({ row, grants }) => {
    const { c, calls } = setup({ rows: [row], grants }); await c.load({});
    expect(await c.requestUninstall({ pluginId: row.pluginId })).toBe(false);
    expect(calls).toEqual([]); expect(c.getSnapshot().pendingUninstall).toBeNull();
  });

  it('locks activation and duplicate removal until confirmation settles, keeping the row unchanged', async () => {
    const pending = deferred<{ pluginId: string; removedDigests: readonly string[] }>();
    const { c } = setup({ lifecycle: { uninstall: () => pending.promise } }); await c.load({});
    await c.requestUninstall({ pluginId: added.pluginId });
    expect(await c.setEnabled({ pluginId: added.pluginId, enabled: false })).toBe(false);
    const write = c.confirmUninstall({});
    expect(await c.confirmUninstall({})).toBe(false); c.cancelUninstall({}); c.setDeleteMemory({ checked: true });
    expect(c.getSnapshot().pendingUninstall?.deleteMemory).toBe(false);
    expect(c.getSnapshot().plugins?.[0]?.enabled).toBe(true);
    expect(await c.setEnabled({ pluginId: bundled.pluginId, enabled: false })).toBe(true);
    pending.resolve({ pluginId: added.pluginId, removedDigests: preview.archiveDigests }); expect(await write).toBe(true);
    expect(c.getSnapshot().plugins).toEqual([{ ...bundled, enabled: false }]);
  });

  it('does not resurrect a removed row when an older list settles later', async () => {
    const { c, api } = setup(); await c.load({}); await c.requestUninstall({ pluginId: added.pluginId });
    const pending = deferred<readonly AgentPluginSummary[]>(); api.list = () => pending.promise;
    const read = c.load({}); await c.confirmUninstall({}); pending.resolve([added, bundled]); await read;
    expect(c.getSnapshot().plugins?.map(p => p.pluginId)).toEqual(['bundled']);
  });

  it('reports a changed-preview refusal without echoing secrets and requires a fresh preview', async () => {
    const { c } = setup({ lifecycle: { uninstall: async () => { throw Object.assign(new Error('token=secret /private/path'), { code: 'AGENT_PLUGIN_CHANGED_SINCE_PREVIEW' }); } } });
    await c.load({}); await c.requestUninstall({ pluginId: added.pluginId });
    expect(await c.confirmUninstall({})).toBe(false);
    expect(c.getSnapshot().actionError).toBe('Cannot uninstall Extra Skills: the package changed after preview. Review it again.');
    expect(c.getSnapshot().plugins?.map(p => p.pluginId)).toEqual(['extra-skills', 'bundled']);
    expect(c.getSnapshot().pendingUninstall).toBeNull();
    expect(c.getSnapshot().busyIds).toEqual([]);
  });

  it('does not reopen a cancelled preview when it arrives late', async () => {
    const pending = deferred<AgentPluginUninstallPreview>();
    const { c } = setup({ lifecycle: { previewUninstall: () => pending.promise } }); await c.load({});
    const read = c.requestUninstall({ pluginId: added.pluginId }); c.cancelUninstall({}); pending.resolve(preview);
    expect(await read).toBe(false); expect(c.getSnapshot().pendingUninstall).toBeNull();
    expect(c.getSnapshot().busyIds).toEqual([]);
  });

  it('ignores late uninstall settlement after disposal', async () => {
    const pending = deferred<{ pluginId: string; removedDigests: readonly string[] }>();
    let signal: AbortSignal | undefined;
    const { c } = setup({ lifecycle: { uninstall: (_input, options) => { signal = options?.signal; return pending.promise; } } }); await c.load({});
    await c.requestUninstall({ pluginId: added.pluginId }); const write = c.confirmUninstall({}); c.dispose({});
    expect(signal?.aborted).toBe(true);
    const disposed = c.getSnapshot(); pending.resolve({ pluginId: added.pluginId, removedDigests: preview.archiveDigests });
    expect(await write).toBe(false); expect(c.getSnapshot()).toBe(disposed);
  });
});

it('keeps lifecycle actions unavailable when a host supplies only read and activation', async () => {
  const api = createMemoryAgentPluginsApi({ plugins: [added] });
  const c = createAgentPluginsController({ api, permissions }); await c.load({});
  expect(c.canUninstall({ pluginId: added.pluginId })).toBe(false);
  expect(await c.requestUninstall({ pluginId: added.pluginId })).toBe(false);
  expect(await c.confirmUninstall({})).toBe(false);
  expect(c.getSnapshot().plugins).toEqual([added]);
});

it('rechecks provider ownership and dependents if the list changes during consent', async () => {
  const { c, api, calls } = setup(); await c.load({}); await c.requestUninstall({ pluginId: added.pluginId });
  api.list = async () => [{ ...added, requiredBy: ['new-dependent'] }]; await c.load({});
  expect(await c.confirmUninstall({})).toBe(false);
  expect(c.getSnapshot().actionError).toBe('Cannot uninstall Extra Skills: another enabled plugin needs it.');
  expect(calls).toEqual([['preview', { pluginId: added.pluginId }]]);
  await c.requestUninstall({ pluginId: added.pluginId });
  expect(calls).toHaveLength(1);
  api.list = async () => [{ ...added, providerPlugin: 'provider' }]; await c.load({});
  expect(await c.setEnabled({ pluginId: added.pluginId, enabled: false })).toBe(false);
  expect(await c.requestUninstall({ pluginId: added.pluginId })).toBe(false);
  expect(calls).toHaveLength(1);
});

it('rejects mismatched previews before presenting consent and hides unrecognized host errors', async () => {
  const { c } = setup({ lifecycle: { previewUninstall: async () => ({ ...preview, pluginId: 'other-package' }) } });
  await c.load({}); expect(await c.requestUninstall({ pluginId: added.pluginId })).toBe(false);
  expect(c.getSnapshot().pendingUninstall).toBeNull();
  expect(c.getSnapshot().actionError).toBe('Cannot uninstall Extra Skills: the host could not complete the request. Reload the list and review it again.');
  expect(c.getSnapshot().plugins).toEqual([added, bundled]);
  expect(c.getSnapshot().busyIds).toEqual([]);
});

it.each([{ archiveDigests: [] }, { archiveDigests: ['not-a-digest'] }, { archiveDigests: ['a'.repeat(64), 'a'.repeat(64)] }])('refuses an empty, malformed or duplicated archive consent target %#', async ({ archiveDigests }) => {
  const { c, calls } = setup({ lifecycle: { previewUninstall: async () => ({ ...preview, archiveDigests }) } });
  await c.load({}); expect(await c.requestUninstall({ pluginId: added.pluginId })).toBe(false);
  expect(c.getSnapshot().pendingUninstall).toBeNull();
  expect(await c.confirmUninstall({})).toBe(false);
  expect(calls).toEqual([]);
});
