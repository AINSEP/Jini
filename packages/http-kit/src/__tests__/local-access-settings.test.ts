import { bindings, createDaemon, createToolRegistry, registerPackTools } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import {
  createLocalAccessModeStore, createLocalAccessPack, createLocalAccessSecretStore,
  type LocalAccessModeOptions,
} from '../local-access.js';

function fixture(config: LocalAccessModeOptions = {}) {
  const secret = createLocalAccessSecretStore();
  const modes = createLocalAccessModeStore({ initialMode: 'open', ...config });
  const deliverToShell = vi.fn();
  const tokenLocation = 'Settings > Local access > Copy MCP token';
  const packs = [createLocalAccessPack({
    modes, secret, origin: 'http://localhost:9000', tokenLocation, deliverToShell,
    policy: { authorize: () => 'allow' },
  })] as const;
  const daemon = createDaemon({ packs, bindings: bindings({}) });
  const registry = createToolRegistry({});
  const tools = registerPackTools({ registry, packs, daemon });
  const controller = new AbortController();
  const ctx = { principal: { id: 'agent' }, run: { id: 'run' }, signal: controller.signal, executionId: 'call' };
  const options = { onApprovalStateChange: vi.fn() };
  const get = (input: unknown = {}) => tools[0]!.handler({ ...ctx, input });
  const set = (input: unknown) => tools[1]!.handler({ ...ctx, input }, options);
  return { get, set, secret, modes, registry, deliverToShell, tokenLocation, controller, options };
}

const lock = { mode: 'locked' };
const open = { mode: 'open' };

it('registers a read and a write, locks immediately and isolates the shell header', async () => {
  const confirmUnlock = vi.fn();
  const f = fixture({ confirmUnlock });
  expect(f.registry.list({})).toMatchObject([
    { id: 'settings.local_access.get', readOnly: true },
    { id: 'settings.local_access.set', readOnly: false, sideEffects: 'mutates-durable-state' },
  ]);
  expect(await f.get()).toEqual(open);
  const listener = vi.fn();
  const unsubscribe = f.modes.subscribe(listener);
  const pending = f.set(lock);
  expect(f.modes.get()).toBe('locked');
  expect(await pending).toEqual({ ...lock, tokenLocation: f.tokenLocation });
  expect(f.deliverToShell).toHaveBeenCalledWith({
    'Set-Cookie': 'local_access_9000=' + f.secret.token() + '; Path=/; HttpOnly; SameSite=Strict',
    tokenLocation: f.tokenLocation,
  });
  expect(confirmUnlock).not.toHaveBeenCalled();
  expect(listener).toHaveBeenCalledWith('locked');
  unsubscribe();
  confirmUnlock.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await expect(f.set(open)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
  expect(await f.get()).toEqual(lock);
  expect(confirmUnlock).toHaveBeenCalledWith(expect.objectContaining({
    risk: 'write', requiresConfirmation: true, previous: 'locked', mode: 'open',
  }), f.options);
  expect(await f.set(open)).toEqual(open);
  expect(listener).toHaveBeenCalledOnce();
});

it('ignores disk unlocks across restart and fails closed without a host card', async () => {
  let saved: unknown;
  const checkpoint = { read: () => saved, write: ({ mode }: { mode: string }) => { saved = mode; } };
  const f = fixture({ checkpoint });
  expect(f.modes.observeDisk('locked')).toBe('locked');
  expect(f.modes.observeDisk('open')).toBe('locked');
  const restarted = fixture({ checkpoint });
  expect(restarted.modes.observeDisk('open')).toBe('locked');
  await expect(restarted.set(open)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
  await expect(restarted.modes.set({ mode: 'open' })).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
  await expect(restarted.set({ ...open, approved: true })).rejects.toMatchObject({ code: 'INVALID_SET' });
  await expect(restarted.get(lock)).rejects.toMatchObject({ code: 'INVALID_GET' });
  expect(() => restarted.modes.observeDisk(null)).toThrow(expect.objectContaining({ code: 'INVALID_MODE' }));
  expect(await restarted.get()).toEqual(lock);
  const approved = fixture({ checkpoint, confirmUnlock: async () => true });
  expect(await approved.set(open)).toEqual(open);
  expect(saved).toBe('open');
});

it.each(['cancel', 'relock'])('discards stale approval after %s', async action => {
  const f = fixture({ confirmUnlock: async () => true });
  await f.set(lock);
  const pending = f.set(open);
  if (action === 'cancel') f.controller.abort();
  else await f.set(lock);
  await expect(pending).rejects.toMatchObject({ code: 'APPROVAL_STALE' });
  expect(await f.get()).toEqual(lock);
});


it('starts locked unless the trusted host explicitly configures compatibility mode', () => {
  expect(createLocalAccessModeStore().get()).toBe('locked');
  expect(createLocalAccessModeStore({ initialMode: 'open' }).get()).toBe('open');
});
