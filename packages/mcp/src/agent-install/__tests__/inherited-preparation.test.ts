import { expect, it, vi } from 'vitest';
import { fakeFileLock } from '@jini-ai/core/contracts/runtime/testing';
import { createInheritedMcpPreparation } from '../inherited-preparation.js';
import type { OwnedJsonInstallFiles } from '../owned-json-install.js';

function fixture() {
  const files: OwnedJsonInstallFiles = {
    fileLock: fakeFileLock(),
    writer: { backupOriginalOnce: async () => {}, writeText: async () => {} },
  };
  const install = vi.fn(async () => {});
  const getDef = vi.fn(({ id }: { id: string }) => id === 'missing' ? null : {
    externalMcpInjection: id === 'antigravity' ? 'env-passthrough' as const : 'claude-mcp-json' as const,
  });
  const launch = { command: 'node', args: ['/bridge/serve.js'], env: { ELECTRON_RUN_AS_NODE: '1' } };
  const ctx = { home: '/host-selected-home', platform: 'linux' as const };
  const prepare = createInheritedMcpPreparation({ getDef, launch, ctx, files }, { install });
  return { prepare, install, launch, files, ctx };
}

it('prepares the static agy connector through the existing owned installer and injected host context', async () => {
  const f = fixture();
  await f.prepare({ agentId: 'antigravity', allowed: true });
  expect(f.install.mock.calls).toEqual([[{
    agentId: 'antigravity', allowed: true, files: f.files,
    spec: f.launch, ctx: { ...f.ctx, serverName: 'jini' },
  }]]);
  expect(JSON.stringify(f.install.mock.calls)).not.toMatch(/JINI_RUN_ID|JINI_DAEMON_TOKEN|JINI_DAEMON_URL/);
});

it('refuses missing consent before invoking even an injected installer', async () => {
  const f = fixture();
  await expect(f.prepare({ agentId: 'antigravity', allowed: false })).rejects.toThrow(/approval/i);
  expect(f.install).not.toHaveBeenCalled();
});

it('does not install temporary-config engines and fails an unknown engine closed', async () => {
  const f = fixture();
  await f.prepare({ agentId: 'claude', allowed: false });
  expect(f.install).not.toHaveBeenCalled();
  await expect(f.prepare({ agentId: 'missing', allowed: true })).rejects.toThrow(/Unknown/);
});

it('awaits installation and propagates failures before the caller can launch a run', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const f = fixture();
  f.install.mockImplementationOnce(async () => gate);
  let prepared = false;
  const pending = f.prepare({ agentId: 'antigravity', allowed: true }).then(() => { prepared = true; });
  await Promise.resolve();
  expect(prepared).toBe(false);
  release();
  await pending;
  expect(prepared).toBe(true);
  const failure = new Error('connector refused');
  f.install.mockRejectedValueOnce(failure);
  await expect(f.prepare({ agentId: 'antigravity', allowed: true })).rejects.toBe(failure);
});

it('snapshots the static launch so later host mutations cannot persist run credentials', async () => {
  const f = fixture();
  f.launch.args.push('--unexpected');
  Object.assign(f.launch.env, { JINI_DAEMON_TOKEN: 'private' });
  await f.prepare({ agentId: 'antigravity', allowed: true });
  expect(f.install.mock.calls).toEqual([[{
    agentId: 'antigravity', allowed: true, files: f.files,
    spec: { command: 'node', args: ['/bridge/serve.js'], env: { ELECTRON_RUN_AS_NODE: '1' } },
    ctx: { ...f.ctx, serverName: 'jini' },
  }]]);
});

it('uses the real installer credential guard to refuse run credentials in persistent configuration', async () => {
  const f = fixture();
  const prepare = createInheritedMcpPreparation({
    getDef: () => ({ externalMcpInjection: 'env-passthrough' }), ctx: f.ctx, files: f.files,
    launch: { command: 'node', args: ['/bridge/serve.js'], env: { JINI_DAEMON_TOKEN: 'private-run-key' } },
  });
  await expect(prepare({ agentId: 'antigravity', allowed: true })).rejects.toThrow('MCP connector contains run environment values and cannot be saved.');
});

it("registers the connector under the host's own server name, leaving the default installer in charge of the rest", async () => {
  const f = fixture();
  const getDef = () => ({ externalMcpInjection: 'env-passthrough' as const });
  const prepare = createInheritedMcpPreparation({ getDef, launch: f.launch, ctx: f.ctx, files: f.files }, { install: f.install, serverName: 'acme-tools' });
  await prepare({ agentId: 'antigravity', allowed: true });
  expect(f.install).toHaveBeenCalledWith(expect.objectContaining({ ctx: { ...f.ctx, serverName: 'acme-tools' } }));
});

it('refuses an unusable server name when the hook is created, before any settings file is touched', () => {
  const f = fixture();
  expect(() => createInheritedMcpPreparation({ getDef: () => null, launch: f.launch, ctx: f.ctx, files: f.files }, { serverName: 'two__parts' }))
    .toThrow('Invalid MCP server name "two__parts"');
});
