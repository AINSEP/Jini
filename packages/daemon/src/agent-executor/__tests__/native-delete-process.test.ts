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

it.each(['allowDeleteWithoutAsking', 'allowDeleteWithoutApproval'])('starts without the hook when staging fails while %s is on', async setting => {
  const { hook, scope, staged, warn } = fixture();
  hook.prepare.mockRejectedValue(new Error('fixture hook failed'));
  Object.assign(staged.prepared.admitted.input, { agentBehavior: { [setting]: true } });
  await expect(prepareNativeDeleteProcess({ scope, staged })).resolves.toBeUndefined();
  expect(hook.close).toHaveBeenCalledOnce();
  expect(warn).toHaveBeenCalledWith({ message: expect.stringContaining('NATIVE_DELETE_HOOK_UNAVAILABLE') });
});

function unready(input: Record<string, unknown> = {}) {
  const run = fixture();
  run.hook.isReady.mockReturnValue(false);
  const emit = vi.fn(async (_event: unknown) => ({}));
  Object.assign(run.scope.lifecycle, { emit });
  Object.assign(run.staged.prepared.admitted.input, input);
  const stdout = new EventEmitter();
  const kill = vi.fn();
  const child = Object.assign(new EventEmitter(), { stdout, kill }) as unknown as ChildProcess;
  return { ...run, emit, stdout, kill, child };
}

it('stops the child and fails the run once when the hook never reported in', async () => {
  const { scope, staged, child, stdout, kill, emit } = unready();
  (await prepareNativeDeleteProcess({ scope, staged }))!.watch({ child, kind: 'ok' });
  expect(kill).not.toHaveBeenCalled();
  stdout.emit('data', 'first');
  child.emit('exit');
  expect(kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  expect(emit).toHaveBeenCalledExactlyOnceWith({ runId: 'one', input: { event: 'error', data: expect.objectContaining({
    error: { code: 'DELETE_APPROVAL_UNAVAILABLE', message: expect.stringContaining('delete approval hook') },
  }) } });
});

it.each([
  ['delete without a card is allowed', { agentBehavior: { allowDeleteWithoutApproval: true } }],
  ['delete without asking is on', { agentBehavior: { allowDeleteWithoutAsking: true } }],
  ['the agent has neither a shell nor file writes', { nativeCapabilities: { shell: false, fileWrite: false } }],
])('only logs a missing hook when %s', async (_name, input) => {
  const { scope, staged, child, stdout, kill, emit, warn } = unready(input);
  (await prepareNativeDeleteProcess({ scope, staged }))!.watch({ child, kind: 'ok' });
  stdout.emit('data', 'first');
  child.emit('exit');
  expect(kill).not.toHaveBeenCalled();
  expect(emit).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledExactlyOnceWith({ message: expect.stringContaining('NATIVE_DELETE_HOOK_UNAVAILABLE') });
});

it('leaves an ACP child running while it starts up, and hands the session a check for right before the prompt', async () => {
  const { hook, scope, staged, child, stdout, kill, emit } = unready();
  Object.assign(staged.prepared.admitted.def, { streamFormat: 'acp-json-rpc' });
  const prepared = (await prepareNativeDeleteProcess({ scope, staged }))!;
  prepared.watch({ child, kind: 'ok' });
  stdout.emit('data', 'initialize answer');
  child.emit('exit');
  expect(kill).not.toHaveBeenCalled();
  expect(emit).not.toHaveBeenCalled();
  expect(prepared.nativeDeleteReady?.()).toBe(false);
  hook.isReady.mockReturnValue(true);
  expect(prepared.nativeDeleteReady?.()).toBe(true);
});

it('gives an ACP session no check when the person lets deletes go ahead', async () => {
  const { scope, staged } = unready({ agentBehavior: { allowDeleteWithoutApproval: true } });
  Object.assign(staged.prepared.admitted.def, { streamFormat: 'acp-json-rpc' });
  expect((await prepareNativeDeleteProcess({ scope, staged }))?.nativeDeleteReady).toBeUndefined();
});
