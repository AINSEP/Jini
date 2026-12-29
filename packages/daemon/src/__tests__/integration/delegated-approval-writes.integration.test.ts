import { describe, expect, it, vi } from 'vitest';
import { APPROVAL_WAIT_TIMEOUT_MS, createApprovalHandler, createToolRegistry, type ApprovalAnswer, type ToolExecutionOptions } from '@jini-ai/core';
import { createDelegatedToolBridge } from '../../delegated-tool-bridge.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createToolExecutor } from '../../tool-executor.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function setup() {
  const registry = createToolRegistry({});
  const answer = deferred<ApprovalAnswer>();
  const shown = deferred<void>();
  const publish = vi.fn(async () => ({ published: true, started: true }));
  const write = vi.fn(async () => ({ saved: true }));
  registry.register({
    descriptor: { id: 'deployment_execute_static_publish', readOnly: false },
    policy: { authorize: () => 'allow' },
    handler: createApprovalHandler({
      prepare: async () => ({}),
      describe: () => ({ ask: true, description: 'Publish zoran-new' }),
      askHuman: async (_required, { emitSurface } = {}) => {
        await emitSurface!({ channel: 'mcp-ui', payload: { resource: {
          type: 'resource', resource: { uri: 'ui://confirm/publish', mimeType: 'text/html', text: '<button>Confirm</button>' },
        } } });
        shown.resolve();
        return answer.promise;
      },
      run: publish,
      notConfirmed: ({ reason }) => ({ published: false, reason }),
    }),
  });
  registry.register({ descriptor: { id: 'credential_save' }, policy: { authorize: () => 'allow' }, handler: write });
  registry.register({ descriptor: { id: 'check_messages', readOnly: true }, policy: { authorize: () => 'allow' }, handler: async () => ({ messages: [] }) });
  const toolExecutor = createToolExecutor({ registry });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'approval-regression' });
  // Each HTTP request creates its own bridge; the executor must own the shared wait state.
  const call = (toolId: string, toolUseId: string, runId = run.id, signal?: AbortSignal) =>
    createDelegatedToolBridge({ lifecycle, toolExecutor }).execute({ runId, toolUseId, toolId, principal: { id: 'owner' }, input: {} }, signal ? { signal } : {});
  return { answer, shown, publish, write, call, lifecycle, run, toolExecutor };
}

describe('s1: approval pending across concurrent delegated calls', () => {
  it.each(['timeout', 'abort'] as const)('releases a stalled approval on %s and ignores late progress', async ending => {
    vi.useFakeTimers();
    try {
      const registry = createToolRegistry({});
      const transport = new AbortController();
      const answer = deferred<string>();
      let progress: ToolExecutionOptions['onApprovalStateChange'];
      registry.register({ descriptor: { id: 'publish' }, policy: { authorize: () => 'allow' },
        handler: async ({ input }, options) => {
          if (input === 'save') return 'saved';
          progress = options?.onApprovalStateChange;
          progress?.({ pending: true });
          return answer.promise;
        } });
      const executor = createToolExecutor({ registry });
      const args = { run: { id: 'run' }, principal: { id: 'owner' }, input: {} };
      const pending = executor.execute({ ...args, toolId: 'publish' }, { signal: transport.signal });
      await vi.advanceTimersByTimeAsync(0);
      expect((await executor.execute({ ...args, toolId: 'publish', input: 'save' })).status).toBe('failed');
      if (ending === 'timeout') await vi.advanceTimersByTimeAsync(APPROVAL_WAIT_TIMEOUT_MS);
      else transport.abort();
      const result = await pending;
      expect(result.status).toBe(ending === 'timeout' ? 'timed-out' : 'cancelled');
      if (ending === 'timeout') expect(result.error).toContain('nobody approved it within 30 minutes');
      progress?.({ pending: true });
      expect((await executor.execute({ ...args, toolId: 'publish', input: 'save' })).output).toBe('saved');
      answer.resolve('too late');
    } finally { vi.useRealTimers(); }
  });

  it('aborts a promise-based confirmation when the run ends and ignores a late approval', async () => {
    const registry = createToolRegistry({});
    const shown = deferred<void>();
    const answer = deferred<'confirm'>();
    const publish = vi.fn(async () => 'published');
    registry.register({ descriptor: { id: 'publish', requiresConfirmation: true, inputSchema: { type: 'object' } },
      policy: { authorize: () => 'allow' }, handler: publish });
    registry.register({ descriptor: { id: 'write' }, policy: { authorize: () => 'allow' }, handler: async () => 'saved' });
    let signal: AbortSignal | undefined;
    const toolExecutor = createToolExecutor({ registry }, { delegate: { onConfirm: request => {
      signal = request.signal;
      shown.resolve();
      return answer.promise;
    } } });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const { run } = await lifecycle.start({ contextRef: 'approval' });
    const principal = { id: 'owner' };
    const pending = createDelegatedToolBridge({ lifecycle, toolExecutor }).execute({
      runId: run.id, principal, toolUseId: 'call', toolId: 'publish', input: {},
    });
    await shown.promise;
    await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
    await expect(pending).resolves.toMatchObject({ status: 'cancelled' });
    expect(signal?.aborted).toBe(true);
    answer.resolve('confirm');
    expect((await toolExecutor.execute({ principal, run, toolId: 'write', input: {} })).output).toBe('saved');
    expect(publish).not.toHaveBeenCalled();
  });

  it('refuses another call to the waiting tool while allowing unrelated writes and reads', async () => {
    const h = await setup();
    const pending = h.call('deployment_execute_static_publish', 'publish');
    await h.shown.promise;
    try {
      const refused = await h.call('deployment_execute_static_publish', 'parallel-publish');
      expect(refused.status).toBe('failed');
      expect(refused.errorKind).toBe('validation');
      expect(JSON.parse(refused.error!)).toMatchObject({ status: 'awaiting_approval', started: false, pendingToolId: 'deployment_execute_static_publish' });
      expect(h.publish).not.toHaveBeenCalled();
      expect(h.write).not.toHaveBeenCalled();
      expect((await h.call('credential_save', 'independent-write')).status).toBe('completed');
      expect((await h.call('check_messages', 'read')).output).toEqual({ messages: [] });
      const other = await h.lifecycle.start({ contextRef: 'another-conversation' });
      expect((await h.call('credential_save', 'other-run', other.run.id)).status).toBe('completed');
    } finally {
      h.answer.resolve({ confirmed: true });
      await pending;
    }
    expect(h.publish).toHaveBeenCalledTimes(1);
    expect((await h.call('credential_save', 'after-confirm')).status).toBe('completed');
    expect(h.write).toHaveBeenCalledTimes(3);
  });

  it.each(['deny', 'abort', 'transport-failure'] as const)('releases the write block after %s without publishing', async (ending) => {
    const h = await setup();
    const controller = new AbortController();
    const pending = h.call('deployment_execute_static_publish', 'publish', h.run.id, controller.signal);
    await h.shown.promise;
    try {
      expect((await h.call('deployment_execute_static_publish', 'parallel-publish')).status).toBe('failed');
      expect(h.write).not.toHaveBeenCalled();
    } finally {
      if (ending === 'abort') controller.abort();
      else if (ending === 'transport-failure') h.answer.reject(new Error('confirmation transport disconnected'));
      else h.answer.resolve({ confirmed: false, reason: 'declined' });
      await pending;
    }
    expect(h.publish).not.toHaveBeenCalled();
    expect((await h.call('credential_save', 'after-close')).status).toBe('completed');
    expect(h.write).toHaveBeenCalledTimes(1);
  });

  it('also blocks duplicate calls for the executor native confirmation gate', async () => {
    const registry = createToolRegistry({});
    const asked = deferred<string>();
    const publish = vi.fn(async () => ({ started: true }));
    const write = vi.fn(async () => 'saved');
    registry.register({ descriptor: { id: 'publish', requiresConfirmation: true }, policy: { authorize: () => 'allow' }, handler: publish });
    registry.register({ descriptor: { id: 'write' }, policy: { authorize: () => 'allow' }, handler: write });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: ({ executionId }) => { asked.resolve(executionId); } } });
    const args = { run: { id: 'run' }, principal: { id: 'owner' }, input: {} };
    const pending = executor.execute({ ...args, toolId: 'publish' });
    const executionId = await asked.promise;
    try {
      const refused = await executor.execute({ ...args, toolId: 'publish' });
      expect(refused.status).toBe('failed');
      expect(JSON.parse(refused.error!)).toMatchObject({ status: 'awaiting_approval', started: false, pendingToolId: 'publish' });
      expect(publish).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect((await executor.execute({ ...args, toolId: 'write' })).status).toBe('completed');
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      executor.resumeConfirmation({ executionId, decision: 'confirm' });
      await pending;
    }
    expect(publish).toHaveBeenCalledTimes(1);
    expect((await executor.execute({ ...args, toolId: 'write' })).status).toBe('completed');
  });

  it('allows distinct tools to wait for separate confirmations in the same run', async () => {
    const registry = createToolRegistry({});
    const decisions = new Map<string, ReturnType<typeof deferred<'confirm' | 'deny'>>>();
    const a = vi.fn(async () => 'a written');
    const b = vi.fn(async () => 'b written');
    for (const [id, handler] of [['a', a], ['b', b]] as const) {
      registry.register({ descriptor: { id, requiresConfirmation: true }, policy: { authorize: () => 'allow' }, handler });
    }
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: ({ tool }) => {
      const answer = deferred<'confirm' | 'deny'>();
      decisions.set(tool.id, answer);
      return answer.promise;
    } } });
    const args = { run: { id: 'run' }, principal: { id: 'owner' }, input: {} };
    const first = executor.execute({ ...args, toolId: 'a' });
    await vi.waitFor(() => expect(decisions.has('a')).toBe(true));
    const second = executor.execute({ ...args, toolId: 'b' });
    try {
      await vi.waitFor(() => expect(decisions.has('b')).toBe(true));
      decisions.get('b')!.resolve('confirm');
      await expect(second).resolves.toMatchObject({ status: 'completed', output: 'b written' });
      expect(a).not.toHaveBeenCalled();
      expect(b).toHaveBeenCalledOnce();
    } finally {
      decisions.get('b')?.resolve('deny');
      decisions.get('a')!.resolve('deny');
      await Promise.all([first, second]);
    }
    await expect(first).resolves.toMatchObject({ status: 'confirmation-denied' });
  });

  it('rechecks a write admitted before an approval opened while asynchronous guidance was preparing', async () => {
    const registry = createToolRegistry({});
    const guidance = deferred<string>();
    const preparing = deferred<void>();
    const asked = deferred<void>();
    const answer = deferred<ApprovalAnswer>();
    const write = vi.fn(async () => 'saved');
    registry.register({
      descriptor: { id: 'publish', metadata: { guidanceCapabilities: ['writer'] } }, policy: { authorize: () => 'allow' },
      handler: createApprovalHandler({
        prepare: async ({ ctx }) => ({ input: ctx.input }),
        describe: ({ prepared }) => ({ ask: prepared.input !== 'write', description: 'Publish' }),
        askHuman: async () => { asked.resolve(); return answer.promise; },
        run: async ({ prepared }) => prepared.input === 'write' ? write() : { started: true },
        notConfirmed: () => ({ started: false }),
      }),
    });
    const prepareGuidance = vi.fn(async () => '').mockImplementationOnce(async () => {
      preparing.resolve();
      return guidance.promise;
    });
    const executor = createToolExecutor({ registry }, { prepareGuidance });
    const args = { run: { id: 'run' }, principal: { id: 'owner' }, input: {} };
    const delayedWrite = executor.execute({ ...args, toolId: 'publish', input: 'write' });
    await preparing.promise;
    const pending = executor.execute({ ...args, toolId: 'publish' });
    await asked.promise;
    try {
      guidance.resolve('Writing instructions');
      const refused = await delayedWrite;
      expect(refused.status).toBe('failed');
      expect(JSON.parse(refused.error!)).toMatchObject({ status: 'awaiting_approval', started: false });
      expect(write).not.toHaveBeenCalled();
    } finally {
      answer.resolve({ confirmed: true });
      await pending;
    }
  });
});
