import { afterEach, expect, it, vi } from 'vitest';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { FileLockPort, FileLockPortOptions } from '@jini-ai/core/contracts/runtime';
import type { AgentPluginLayout } from '@jini-ai/core/contracts/headless/plugin-host';
import { bindAgentPluginMemoryHost } from '../plugin-memory.js';
import { forceRemove } from '../../lifecycle/__tests__/fixtures/force-remove.js';

const roots: string[] = [];
// Migration makes adopted packages read-only; restore their permissions before deleting fixtures.
afterEach(async () => { for (const root of roots.splice(0)) await forceRemove(root); });

async function fixture() {
  const root = await filesystem.realpath(await filesystem.mkdtemp(path.join(os.tmpdir(), 'plugin-memory-host-')));
  roots.push(root);
  const layout = { root, forWorkspace: ({ workspaceId }: { workspaceId: string }) => {
    if (!/^[a-z]+$/.test(workspaceId)) throw new Error('private validation detail');
    return { root: path.join(root, 'ws', workspaceId) };
  } } as AgentPluginLayout;
  const locks: { lockPath: string; options: FileLockPortOptions | undefined }[] = [];
  const withFileLock: FileLockPort['withFileLock'] = async ({ lockPath, run }, options) => {
    locks.push({ lockPath, options });
    return run({ lockPath, assertHeld: async () => {} });
  };
  const warn = vi.fn();
  const formatError = vi.fn(() => '[redacted]');
  const record = vi.fn(() => ({ errorId: 'ERR-0123-4567-89AB-CDEF' }));
  const bound = bindAgentPluginMemoryHost({
    filesystem, withFileLock, workspaceDirectory: ({ layout }) => path.join(layout.root, 'ws'), warn, formatError, reporter: { record },
  });
  const contain = async ({ root, entryPath }: { root: string; entryPath: string }) => path.resolve(root, entryPath);
  return { root, layout, locks, warn, formatError, record, bound, contain };
}

it('passes the migration-safe lock options and preserves critical-section results and failures', async () => {
  const f = await fixture();
  const workspaceRoot = f.layout.forWorkspace({ workspaceId: 'active' }).root;
  const required = { workspaceRoot, pluginId: 'sample', contain: f.contain };
  await expect(f.bound.withAgentPluginStateLock({ ...required, run: async () => 42 })).resolves.toBe(42);
  const fault = new Error('critical section failed');
  await expect(f.bound.withAgentPluginStateLock({ ...required, run: async () => { throw fault; } })).rejects.toBe(fault);
  expect(f.locks).toHaveLength(2);
  expect(f.locks[0]).toEqual({
    lockPath: path.join(workspaceRoot, 'staging', '.plugin-state-sample.lock'),
    options: { staleMs: Infinity, createParent: true },
  });
});

it('routes invalid workspace and sibling faults through the reporter and warns with fixed copy', async () => {
  const f = await fixture();
  for (const id of ['bad_id', 'broken']) await filesystem.mkdir(path.join(f.root, 'ws', id), { recursive: true });
  const fault = new Error('private sibling detail');
  const contain = async (input: { root: string; entryPath: string }) => {
    if (input.root.endsWith('/broken')) throw fault;
    return f.contain(input);
  };
  await f.bound.migrateSiblingAgentPluginLayouts({ layout: f.layout, workspaceId: 'active', contain });
  expect(f.warn.mock.calls.map(([input]) => input.message).sort()).toEqual([
    '[agent-plugins:migration-failed] A legacy workspace folder could not be opened. (error ERR-0123-4567-89AB-CDEF)',
    '[agent-plugins:migration-failed] Plugin memory could not be migrated for a neighboring workspace. (error ERR-0123-4567-89AB-CDEF)',
  ]);
  expect(f.record).toHaveBeenCalledWith({ error: fault, step: "Migrate neighboring plugin memory", operation: "plugin.memory.migrate" });
  expect(f.record).toHaveBeenCalledTimes(2);
  expect(f.formatError).not.toHaveBeenCalled();
});

it('uses the shared manifest validator and forwards quarantine events to the warning port', async () => {
  const f = await fixture();
  const workspaceRoot = f.layout.forWorkspace({ workspaceId: 'active' }).root;
  const digest = 'a'.repeat(64);
  const legacy = path.join(workspaceRoot, 'packages', 'sha256', digest);
  await filesystem.mkdir(legacy, { recursive: true });
  await filesystem.writeFile(path.join(legacy, 'plugin.json'), JSON.stringify({ version: '1.0.0' }));
  const result = await f.bound.migrateAgentPluginLayout({ layout: f.layout, workspaceId: 'active', contain: f.contain });
  expect(result.moved).toBe(0);
  await expect(filesystem.stat(legacy)).rejects.toMatchObject({ code: 'ENOENT' });
  const quarantined = f.warn.mock.calls.map(([input]) => input.message).filter(message => message.startsWith('[agent-plugins:migration-quarantined]'));
  expect(quarantined).toHaveLength(1);
  expect(quarantined[0]).toContain(digest);
  expect(quarantined[0]).toContain('legacy-quarantine');
});
