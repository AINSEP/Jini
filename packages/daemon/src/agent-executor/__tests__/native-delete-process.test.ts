import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import type { ExecutorScope, StagedLaunch } from '../launch.js';
import { prepareNativeDeleteProcess } from '../native-delete-process.js';

function fixture() {
  const hook = { prepare: vi.fn(async env => ({ ...env, FIXTURE_HOOK: 'ready' })), begin: vi.fn(),
    close: vi.fn(async () => {}), isReady: vi.fn(() => true), end: vi.fn() };
  const nativeDeleteProcess = vi.fn(() => hook);
  const unlisten = vi.fn();
  const onCancelRequested = vi.fn((_cancellation: { listener(): void }) => unlisten);
  const warn = vi.fn();
  const scope = {
    options: { nativeDeleteApproval: { requestApproval: vi.fn() } }, lifecycle: { onCancelRequested },
    agentRuntime: { strategies: { for: () => ({ nativeDeleteProcess }) } }, logger: { warn },
  } as unknown as ExecutorScope;
  const staged = { childEnv: { EXISTING: 'value' }, prepared: { admitted: { input: { runId: 'one' }, def: {} } } } as unknown as StagedLaunch;
  return { hook, nativeDeleteProcess, onCancelRequested, scope, staged, unlisten, warn };
}

it('backs a standalone child with the owner turn and closes the hook after its process exits', async () => {
  const { hook, onCancelRequested, scope, staged, unlisten } = fixture();
  const prepared = await prepareNativeDeleteProcess({ scope, staged });
  expect(prepared?.env).toEqual({ EXISTING: 'value', FIXTURE_HOOK: 'ready' });
  expect(hook.begin).toHaveBeenCalledWith({ input: { runId: 'one' }, staged: {
    closeToolConnection: undefined, nativeDeleteApproval: { requestApproval: expect.any(Function) },
  } });
  const child = new EventEmitter() as unknown as ChildProcess;
  prepared!.watch({ child, kind: 'ok' });
  onCancelRequested.mock.calls[0]?.[0].listener();
  expect(hook.end).toHaveBeenCalledOnce();
  child.emit('exit');
  child.emit('close');
  expect(hook.isReady).toHaveBeenCalledOnce();
  expect(unlisten).toHaveBeenCalledOnce();
  expect(hook.close).toHaveBeenCalledOnce();
});

it('reports an unavailable hook and refuses the standalone launch when staging fails', async () => {
  const { hook, scope, staged, warn } = fixture();
  hook.prepare.mockRejectedValue(new Error('fixture hook failed'));
  await expect(prepareNativeDeleteProcess({ scope, staged })).rejects.toMatchObject({ code: 'DELETE_APPROVAL_UNAVAILABLE' });
  expect(hook.close).toHaveBeenCalledOnce();
  expect(warn).toHaveBeenCalledWith({ message: expect.stringContaining('NATIVE_DELETE_HOOK_UNAVAILABLE') });
  expect(hook.begin).not.toHaveBeenCalled();
});

it.each([
  ['a run with the card available', {}, true],
  ['only the shell off', { nativeCapabilities: { shell: false } }, true],
  ['a run with neither the shell nor file writes', { nativeCapabilities: { shell: false, fileWrite: false } }, false],
  ['a waived card', { agentBehavior: { allowDeleteWithoutApproval: true } }, false],
  ['a waiver on an unattended run', { agentBehavior: { allowDeleteWithoutApproval: true }, approvals: 'unattended' }, true],
])('asks the hook to hold the native tools only when it must be ready: %s', async (_name, settings, held) => {
  const { hook, scope, staged } = fixture();
  Object.assign(staged.prepared.admitted.input, { cwd: '/workspace', ...settings });
  const prepared = await prepareNativeDeleteProcess({ scope, staged });
  expect(hook.prepare).toHaveBeenCalledWith({ EXISTING: 'value' }, held ? { holdUntilReady: { cwd: '/workspace' } } : {});
  expect(prepared?.readiness?.()).toBe(held ? true : undefined);
});
