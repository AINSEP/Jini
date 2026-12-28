import { describe, expect, it, vi } from 'vitest';
import { createToolRegistry } from '@jini-ai/core';
import { createRecordingAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { withAiTracing } from '../ai-trace-lifecycle.js';
import type { RunAgentPayload, RunProtocolEvent } from '@jini-ai/protocol';
import { createDelegatedToolBridge } from '../delegated-tool-bridge.js';
import { serializeDelegatedToolOutput } from '../tool-result-media.js';
import { createInMemoryEventLog } from '../event-log.js';
import { markUnattendedRun } from '../run-approval-timing.js';
import { createRunLifecycle } from '../run-lifecycle.js';
import { createToolExecutor } from '../tool-executor.js';
import { type ToolExecutionResult, type ToolExecutor } from '../tool-executor-types.js';
import { UNKNOWN_MUTATION_ERROR } from '@jini-ai/chat/server/durable-runs';

const NO_INPUT_SCHEMA = { type: 'object', properties: {}, additionalProperties: false } as const;

async function collectEvents(lifecycle: ReturnType<typeof createRunLifecycle>, runId: string): Promise<RunProtocolEvent[]> {
  const events: RunProtocolEvent[] = [];
  const subscription = await lifecycle.stream({ runId: runId, onEvent: (event) => events.push(event) });
  if (subscription.kind === 'ok') subscription.unsubscribe();
  return events;
}

describe('DelegatedToolBridge', () => {
  it('routes one allowed and one denied delegated call through ToolExecutor with matching run events and audits', async () => {
    const registry = createToolRegistry({});
    const allowedHandler = vi.fn(async (input: { input: unknown }) => ({ echoed: input.input }));
    const deniedHandler = vi.fn(async () => 'must not run');
    registry.register({
      descriptor: { id: 'echo', inputSchema: { type: 'object', properties: { greeting: { type: 'string' } }, required: ['greeting'], additionalProperties: false } },
      handler: allowedHandler,
      policy: { authorize: () => 'allow' },
    });
    registry.register({
      descriptor: { id: 'blocked', inputSchema: { type: 'object', properties: { destructive: { type: 'boolean' } }, required: ['destructive'], additionalProperties: false } },
      handler: deniedHandler,
      policy: { authorize: () => 'deny' },
    });
    const toolExecutor = createToolExecutor({ registry });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });

    const allowed = await bridge.execute({ runId: run.id, toolUseId: 'call-allow', toolId: 'echo', principal: { id: 'user-1' }, input: { greeting: 'hello' } });
    const denied = await bridge.execute({ runId: run.id, toolUseId: 'call-deny', toolId: 'blocked', principal: { id: 'user-1' }, input: { destructive: true } });
    await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });

    expect(allowed.status).toBe('completed');
    expect(denied.status).toBe('denied');
    expect(allowedHandler).toHaveBeenCalledTimes(1);
    expect(deniedHandler).not.toHaveBeenCalled();
    expect(toolExecutor.getAuditRecord({ executionId: allowed.executionId })?.events.map((event) => event.phase)).toEqual([
      'requested',
      'authorized',
      'started',
      'completed',
    ]);
    expect(toolExecutor.getAuditRecord({ executionId: denied.executionId })?.events.map((event) => event.phase)).toEqual([
      'requested',
      'denied',
    ]);

    const agentEvents = (await collectEvents(lifecycle, run.id))
      .filter((event) => event.kind === 'agent')
      .map((event) => event.payload as RunAgentPayload);
    expect(agentEvents).toEqual([
      { type: 'tool_use', id: 'call-allow', name: 'echo', input: { greeting: 'hello' }, toolOrigin: 'bridge' },
      { type: 'tool_result', toolUseId: 'call-allow', content: '{"echoed":{"greeting":"hello"}}' },
      { type: 'tool_use', id: 'call-deny', name: 'blocked', input: { destructive: true }, toolOrigin: 'bridge' },
      {
        type: 'tool_result',
        toolUseId: 'call-deny',
        content: 'Tool execution denied by policy.',
        isError: true,
      },
    ]);
  });

  it.each([
    ['confirm', 'approved', 'completed', 1],
    ['deny', 'declined', 'confirmation-denied', 0],
  ] as const)('traces a host approval handoff and the %s decision against the canonical tool call', async (choice, outcome, status, writes) => {
    const registry = createToolRegistry({});
    const handler = vi.fn(async () => 'saved');
    registry.register({
      descriptor: { id: 'save_draft', inputSchema: NO_INPUT_SCHEMA, requiresConfirmation: true },
      handler,
      policy: { authorize: () => 'allow' },
    });
    const recordFinished = vi.fn();
    const lifecycle = withAiTracing({
      lifecycle: createRunLifecycle({ eventLog: createInMemoryEventLog({}) }), sink: createRecordingAiTraceSink(),
    }, { observability: { recordFinished } });
    const toolExecutor = createToolExecutor({ registry }, { delegate: { onConfirm: async () => choice } });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-approval' });
    const result = await bridge.execute({ runId: run.id, toolUseId: 'save-call', toolId: 'save_draft', principal: { id: 'owner' }, input: {} });
    await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });

    expect(result.status).toBe(status);
    expect(handler).toHaveBeenCalledTimes(writes);
    const spans = recordFinished.mock.calls.map(([span]) => span).filter(span => span.kind === 'approval');
    expect(spans).toMatchObject([
      { name: 'approval.policy', outcome: 'required' },
      { name: 'approval.card', outcome: 'handed-off' },
      { name: 'approval.decision', outcome },
    ]);
    for (const span of spans) {
      expect(span).toMatchObject({ traceId: run.id, attributes: {
        'tool.id': 'save_draft', 'tool.execution_id': result.executionId, 'tool.use_id': 'save-call',
      } });
      expect(span.attributes).not.toHaveProperty('approval.responded_by');
    }
  });

  it.each([true, false])('reports saved work on a failed reply only after a tool records a commit (%s)', async committed => {
    const registry = createToolRegistry({});
    registry.register({
      descriptor: { id: 'save_draft', sideEffects: 'mutates-durable-state' },
      handler: async ctx => {
        if (committed) ctx.noteDurableChange?.();
        return { saved: committed };
      },
      policy: { authorize: () => 'allow' },
    });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: createToolExecutor({ registry }) });
    const { run } = await lifecycle.start({ contextRef: 'save' });
    await bridge.execute({ runId: run.id, toolUseId: 'save', toolId: 'save_draft', principal: { id: 'member' }, input: {} });
    await lifecycle.finish({ runId: run.id, status: 'failed', code: 1, signal: null, resumable: false });

    const end = (await collectEvents(lifecycle, run.id)).find(event => event.kind === 'end');
    expect(end?.payload).toMatchObject({ status: 'failed', code: 1 });
    expect(end?.kind === 'end' ? end.payload.workSaved : undefined).toBe(committed ? true : undefined);
  });

  it('passes unattended run scope to each call and refuses only actions that need a person', async () => {
    const registry = createToolRegistry({});
    const read = vi.fn(async () => 'available');
    const act = vi.fn(async () => 'should never run');
    const onConfirm = vi.fn(() => 'confirm' as const);
    registry.register({ descriptor: { id: 'read', readOnly: true }, handler: read, policy: { authorize: () => 'allow' } });
    registry.register({ descriptor: { id: 'delete', requiresConfirmation: true }, handler: act, policy: { authorize: () => 'allow' } });
    registry.register({ descriptor: { id: 'pay', sideEffects: 'spends-money' }, handler: act, policy: { authorize: () => 'allow' } });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm } });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: executor });
    const { run } = await lifecycle.start({ contextRef: 'background' });
    markUnattendedRun({ lifecycle, runId: run.id });
    const call = (toolId: string) => bridge.execute({ runId: run.id, toolId, toolUseId: toolId, principal: { id: 'owner' }, input: {} });

    for (const toolId of ['delete', 'pay']) {
      await expect(call(toolId)).resolves.toMatchObject({ status: 'failed', errorKind: 'validation', error: expect.stringContaining('Nobody is watching') });
    }
    await expect(call('read')).resolves.toMatchObject({ status: 'completed', output: 'available' });
    expect(act).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
  });

  it('serializes non-string tool output without throwing on circular values', () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;
    expect(serializeDelegatedToolOutput({ output: { ok: true } })).toBe('{"ok":true}');
    expect(serializeDelegatedToolOutput({ output: undefined })).toBe('');
    expect(serializeDelegatedToolOutput({ output: circular })).toBe('[object Object]');
  });

  it('passes an already-string tool output through untouched', () => {
    expect(serializeDelegatedToolOutput({ output: 'already a string' })).toBe('already a string');
  });

  it('falls back to String() when JSON.stringify itself produces undefined (e.g. a function value)', () => {
    const fn = () => 'unused';
    expect(serializeDelegatedToolOutput({ output: fn })).toBe(String(fn));
  });

  it('rethrows and records an error tool_result when ToolExecutor.execute throws before producing a result', async () => {
    const toolExecutor = createToolExecutor({ registry: createToolRegistry({}) });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });

    await expect(
      bridge.execute({ runId: run.id, toolUseId: 'call-missing', toolId: 'missing', principal: { id: 'user-1' }, input: {} }),
    ).rejects.toThrow(/unknown tool "missing"/);

    const agentEvents = (await collectEvents(lifecycle, run.id))
      .filter((event) => event.kind === 'agent')
      .map((event) => event.payload as RunAgentPayload);
    expect(agentEvents).toEqual([
      { type: 'tool_use', id: 'call-missing', name: 'missing', input: {}, toolOrigin: 'bridge' },
      {
        type: 'tool_result',
        toolUseId: 'call-missing',
        content: 'ToolExecutor: unknown tool "missing"',
        errorMessage: 'ToolExecutor: unknown tool "missing"',
        isError: true,
      },
    ]);
  });

  it('reports the confirmation-denied result content when the delegate declines confirmation', async () => {
    const registry = createToolRegistry({});
    registry.register({
      descriptor: { id: 'confirm-me', requiresConfirmation: true, inputSchema: NO_INPUT_SCHEMA },
      handler: async () => 'should not run',
      policy: { authorize: () => 'allow' },
    });
    let notifyAsked!: () => void;
    const asked = new Promise<void>(resolve => { notifyAsked = resolve; });
    let deny!: () => void;
    const answer = new Promise<'deny'>(resolve => { deny = () => resolve('deny'); });
    const toolExecutor = createToolExecutor({ registry }, { delegate: { onConfirm: () => {
      notifyAsked();
      return answer;
    } } });
    let now = 100;
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}, { now: () => now }) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });

    const execution = bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'confirm-me', principal: { id: 'user-1' }, input: {} });
    await asked;
    const openWaits = (await collectEvents(lifecycle, run.id)).filter(event => event.kind === 'approval-wait');
    now = 350;
    deny();
    const result = await execution;

    expect(result.status).toBe('confirmation-denied');
    const events = await collectEvents(lifecycle, run.id);
    const waits = events.filter(event => event.kind === 'approval-wait');
    expect(openWaits).toEqual(waits.slice(0, 1));
    expect(waits.map(({ ts, payload }) => ({ ts, ...payload }))).toEqual([
      { ts: 100, id: result.executionId, pending: true },
      { ts: 350, id: result.executionId, pending: false },
    ]);
    const agentEvents = events
      .filter((event) => event.kind === 'agent')
      .map((event) => event.payload as RunAgentPayload);
    expect(agentEvents).toEqual([
      { type: 'tool_use', id: 'call-1', name: 'confirm-me', input: {}, toolOrigin: 'bridge' },
      {
        type: 'tool_result',
        toolUseId: 'call-1',
        content: 'Tool execution denied during confirmation.',
        isError: true,
      },
    ]);
  });

  it('reports the timed-out result content when the tool outlives its timeout', async () => {
    const registry = createToolRegistry({});
    registry.register({
      descriptor: { id: 'slow', timeoutMs: 10, inputSchema: NO_INPUT_SCHEMA },
      handler: (ctx: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          if (ctx.signal.aborted) {
            reject(new Error('aborted'));
            return;
          }
          ctx.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
      policy: { authorize: () => 'allow' },
    });
    const toolExecutor = createToolExecutor({ registry });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });

    const result = await bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'slow', principal: { id: 'user-1' }, input: {} });

    expect(result.status).toBe('timed-out');
    const agentEvents = (await collectEvents(lifecycle, run.id))
      .filter((event) => event.kind === 'agent')
      .map((event) => event.payload as RunAgentPayload);
    expect(agentEvents).toContainEqual({
      type: 'tool_result',
      toolUseId: 'call-1',
      content: 'Tool execution timed out.',
      isError: true,
    });
  });

  it('reports the failed result content using the handler error message, without throwing', async () => {
    const registry = createToolRegistry({});
    registry.register({
      descriptor: { id: 'flaky', inputSchema: NO_INPUT_SCHEMA },
      handler: async () => {
        throw new Error('boom');
      },
      policy: { authorize: () => 'allow' },
    });
    const toolExecutor = createToolExecutor({ registry });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });

    const result = await bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'flaky', principal: { id: 'user-1' }, input: {} });

    expect(result.status).toBe('failed');
    const agentEvents = (await collectEvents(lifecycle, run.id))
      .filter((event) => event.kind === 'agent')
      .map((event) => event.payload as RunAgentPayload);
    expect(agentEvents).toContainEqual({
      type: 'tool_result',
      toolUseId: 'call-1',
      content: 'boom',
      errorMessage: 'boom',
      isError: true,
    });
  });

  it('aborts immediately when the invocation-supplied transport signal is already aborted before execute() runs', async () => {
    const registry = createToolRegistry({});
    registry.register({
      descriptor: { id: 'cancellable', inputSchema: NO_INPUT_SCHEMA },
      handler: (ctx: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          if (ctx.signal.aborted) {
            reject(new Error('aborted'));
            return;
          }
          ctx.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
      policy: { authorize: () => 'allow' },
    });
    const toolExecutor = createToolExecutor({ registry });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });
    const controller = new AbortController();
    controller.abort();

    const result = await bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'cancellable', principal: { id: 'user-1' }, input: {} }, { signal: controller.signal });

    expect(result.status).toBe('cancelled');
  });

  it('aborts mid-flight when the invocation-supplied transport signal aborts once the handler is running, then unsubscribes its listener', async () => {
    // Aborting from inside the handler (rather than racing a fixed number of
    // `Promise.resolve()` microtask ticks from the test) deterministically
    // guarantees the bridge has already run its
    // `if (invocation.signal.aborted) ... else invocation.signal.addEventListener(...)`
    // check with the signal still un-aborted — i.e. it exercises the `else`
    // (addEventListener) branch, not the immediate-abort branch covered by
    // the "already aborted before execute() runs" case above. `abort()`
    // propagates through chained AbortControllers synchronously, so by the
    // time the outer `transportController.abort()` call returns, the
    // handler's own `ctx.signal` is already aborted.
    const transportController = new AbortController();
    const registry = createToolRegistry({});
    registry.register({
      descriptor: { id: 'cancellable', inputSchema: NO_INPUT_SCHEMA },
      handler: () =>
        new Promise((_resolve, reject) => {
          transportController.abort();
          reject(new Error('aborted'));
        }),
      policy: { authorize: () => 'allow' },
    });
    const toolExecutor = createToolExecutor({ registry });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });

    const result = await bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'cancellable', principal: { id: 'user-1' }, input: {} }, { signal: transportController.signal });

    expect(result.status).toBe('cancelled');

    // The listener was removed in `finally`, so aborting again post-settlement is a no-op — this
    // would throw if `abortFromTransport` (or anything else) were still wired to the signal.
    expect(() => transportController.abort()).not.toThrow();
  });

  it('CR-R6: removes its abort listener in finally on normal completion, even though the signal never aborted', async () => {
    // The test above calls `abort()` a second time to check cleanup, but `AbortController.abort()`
    // only ever dispatches once and the listener was registered with `{ once: true }` — that
    // assertion would still pass even if the explicit `removeEventListener` call in
    // delegated-tool-bridge.ts's `finally` block were deleted, since `{once:true}` already
    // auto-removes a listener that actually fired. This test instruments addEventListener/
    // removeEventListener directly and exercises the path where `{once:true}` never fires at
    // all — normal completion — which is the only path where the explicit cleanup matters.
    const registry = createToolRegistry({});
    registry.register({
      descriptor: { id: 'ok-tool', inputSchema: NO_INPUT_SCHEMA },
      handler: async () => 'done',
      policy: { authorize: () => 'allow' },
    });
    const toolExecutor = createToolExecutor({ registry });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });

    const transportController = new AbortController();
    const addEventListenerSpy = vi.spyOn(transportController.signal, 'addEventListener');
    const removeEventListenerSpy = vi.spyOn(transportController.signal, 'removeEventListener');

    const result = await bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'ok-tool', principal: { id: 'user-1' }, input: {} }, { signal: transportController.signal });

    expect(result.status).toBe('completed');
    expect(addEventListenerSpy).toHaveBeenCalledTimes(1);
    const [, registeredListener] = addEventListenerSpy.mock.calls[0]!;
    expect(removeEventListenerSpy).toHaveBeenCalledWith('abort', registeredListener);
  });

  it('falls back to String(error) when a custom ToolExecutor throws a non-Error value', async () => {
    // `errorMessage`'s `error instanceof Error` ternary has a false branch
    // that `createToolExecutor`'s reference implementation never actually
    // takes (its one rethrow site always throws `new Error(...)`), but
    // `DelegatedToolBridge` is built against the `ToolExecutor` *interface*,
    // so a conforming implementation is free to reject with anything.
    const failingExecutor: ToolExecutor = {
      execute: vi.fn(async () => {
        // eslint-disable-next-line @typescript-eslint/no-throw-literal
        throw 'raw string failure';
      }),
      resumeConfirmation: vi.fn(),
      cancel: vi.fn(),
      getAuditRecord: vi.fn(() => null),
    };
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: failingExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });

    await expect(
      bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'whatever', principal: { id: 'user-1' }, input: {} }),
    ).rejects.toBe('raw string failure');

    const agentEvents = (await collectEvents(lifecycle, run.id))
      .filter((event) => event.kind === 'agent')
      .map((event) => event.payload as RunAgentPayload);
    expect(agentEvents).toContainEqual({
      type: 'tool_result',
      toolUseId: 'call-1',
      content: 'raw string failure',
      errorMessage: 'raw string failure',
      isError: true,
    });
  });

  it('propagates a failure from the catch block\'s own tool_result emit when the run finishes mid-flight (double fault)', async () => {
    // If something else finishes the run concurrently with a delegate's own tool-execution
    // failure, the catch block's own `lifecycle.emit(...tool_result...)` call (line 113) can
    // itself throw — RunLifecycle refuses to emit on an already-terminal run. `finally` must
    // still run its cleanup (unsubscribe, listener removal), and it's this *second* emit
    // failure — not the original tool error — that ultimately propagates to the caller.
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });
    const doubleFaultExecutor: ToolExecutor = {
      execute: vi.fn(async () => {
        await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
        throw new Error('tool exploded');
      }),
      resumeConfirmation: vi.fn(),
      cancel: vi.fn(),
      getAuditRecord: vi.fn(() => null),
    };
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: doubleFaultExecutor });

    await expect(
      bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'whatever', principal: { id: 'user-1' }, input: {} }),
    ).rejects.toThrow(/cannot emit "agent" on terminal run/);
  });

  it('falls back to the default failed-content message when a custom ToolExecutor omits result.error', async () => {
    // `ToolExecutionResult.error` is optional even when `status` is
    // `'failed'` — `createToolExecutor`'s reference implementation always
    // populates it, but `resultContent`'s `result.error ?? 'Tool execution
    // failed.'` fallback exists for a conforming `ToolExecutor` that doesn't.
    const failedResult: ToolExecutionResult = { executionId: 'exec-1', status: 'failed' };
    const bareFailureExecutor: ToolExecutor = {
      execute: vi.fn(async () => failedResult),
      resumeConfirmation: vi.fn(),
      cancel: vi.fn(),
      getAuditRecord: vi.fn(() => null),
    };
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: bareFailureExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });

    const result = await bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'whatever', principal: { id: 'user-1' }, input: {} });

    expect(result).toBe(failedResult);
    const agentEvents = (await collectEvents(lifecycle, run.id))
      .filter((event) => event.kind === 'agent')
      .map((event) => event.payload as RunAgentPayload);
    expect(agentEvents).toContainEqual({
      type: 'tool_result',
      toolUseId: 'call-1',
      content: 'Tool execution failed.',
      isError: true,
    });
  });

  it('aborts the in-flight handler when the owning run is cancelled, reporting a cancelled tool_result', async () => {
    const registry = createToolRegistry({});
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });
    registry.register({
      descriptor: { id: 'waits', inputSchema: NO_INPUT_SCHEMA },
      handler: (ctx) => new Promise((_resolve, reject) => {
        ctx.signal.addEventListener('abort', () => reject(new Error('aborted by run cancel')), { once: true });
        void lifecycle.cancel({ runId: run.id });
      }),
      policy: { authorize: () => 'allow' },
    });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: createToolExecutor({ registry }) });

    const result = await bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'waits', principal: { id: 'user-1' }, input: {} });

    expect(result.status).toBe('cancelled');
    const results = (await collectEvents(lifecycle, run.id))
      .filter((event) => event.kind === 'agent')
      .map((event) => event.payload as RunAgentPayload)
      .filter((payload) => payload.type === 'tool_result');
    expect(results).toEqual([{ type: 'tool_result', toolUseId: 'call-1', content: 'Tool execution cancelled.', isError: true }]);
  });

  it('unsubscribes its run-cancel listener once the call settles, on both the result and the throw path', async () => {
    const registry = createToolRegistry({});
    registry.register({ descriptor: { id: 'ok-tool', inputSchema: NO_INPUT_SCHEMA }, handler: async () => 'done', policy: { authorize: () => 'allow' } });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const unsubscribes: Array<ReturnType<typeof vi.fn>> = [];
    const original = lifecycle.onCancelRequested.bind(lifecycle);
    vi.spyOn(lifecycle, 'onCancelRequested').mockImplementation((args) => {
      const unsubscribe = vi.fn(original(args));
      unsubscribes.push(unsubscribe);
      return unsubscribe;
    });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: createToolExecutor({ registry }) });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });

    await bridge.execute({ runId: run.id, toolUseId: 'call-ok', toolId: 'ok-tool', principal: { id: 'user-1' }, input: {} });
    await expect(bridge.execute({ runId: run.id, toolUseId: 'call-missing', toolId: 'missing', principal: { id: 'user-1' }, input: {} }))
      .rejects.toThrow('ToolExecutor: unknown tool "missing"');

    expect(unsubscribes).toHaveLength(2);
    expect(unsubscribes.map((unsubscribe) => unsubscribe.mock.calls.length)).toEqual([1, 1]);
  });

  it('reports an emit failure on the result path as an error tool_result carrying that emit error, then rethrows it', async () => {
    const registry = createToolRegistry({});
    registry.register({ descriptor: { id: 'ok-tool', inputSchema: NO_INPUT_SCHEMA }, handler: async () => 'done', policy: { authorize: () => 'allow' } });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });
    const originalEmit = lifecycle.emit.bind(lifecycle);
    const emitted: RunAgentPayload[] = [];
    vi.spyOn(lifecycle, 'emit').mockImplementation(async (args) => {
      const data = (args.input as { data: RunAgentPayload }).data;
      emitted.push(data);
      if (data.type === 'tool_result' && !('isError' in data)) throw new Error('event log unavailable');
      return originalEmit(args);
    });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: createToolExecutor({ registry }) });

    await expect(bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'ok-tool', principal: { id: 'user-1' }, input: {} }))
      .rejects.toThrow('event log unavailable');
    expect(emitted.slice(1)).toEqual([
      { type: 'tool_result', toolUseId: 'call-1', content: 'done' },
      { type: 'tool_result', toolUseId: 'call-1', content: 'event log unavailable', isError: true, errorMessage: 'event log unavailable' },
    ]);
  });

  it('re-arms the slow-run notice only after the tool_result is emitted, when a mid-call surface suspended it', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });
    const registry = createToolRegistry({});
    registry.register({
      descriptor: { id: 'form', inputSchema: NO_INPUT_SCHEMA },
      handler: async (_ctx, options) => { await options?.emitSurface?.({ channel: 'a2ui', payload: { message: {} } }); return 'answered'; },
      policy: { authorize: () => 'allow' },
    });
    const order: string[] = [];
    const originalEmit = lifecycle.emit.bind(lifecycle);
    vi.spyOn(lifecycle, 'emit').mockImplementation(async (args) => {
      order.push(`emit:${(args.input as { data: RunAgentPayload }).data.type}`);
      return originalEmit(args);
    });
    const originalSuspend = lifecycle.suspendSlowRunNotice.bind(lifecycle);
    vi.spyOn(lifecycle, 'suspendSlowRunNotice').mockImplementation((args) => { order.push('suspend'); originalSuspend(args); });
    const originalResume = lifecycle.resumeSlowRunNotice.bind(lifecycle);
    vi.spyOn(lifecycle, 'resumeSlowRunNotice').mockImplementation((args) => { order.push('resume'); originalResume(args); });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: createToolExecutor({ registry }) });

    await bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'form', principal: { id: 'user-1' }, input: {} });

    expect(order).toEqual(['emit:tool_use', 'suspend', 'emit:a2ui', 'emit:tool_result', 'resume']);
  });

  it('honours a transport signal passed inside the first argument object, as the delegated-tools route does', async () => {
    const registry = createToolRegistry({});
    const handler = vi.fn(async () => 'must not run');
    registry.register({ descriptor: { id: 'ok-tool', inputSchema: NO_INPUT_SCHEMA }, handler, policy: { authorize: () => 'allow' } });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: createToolExecutor({ registry }) });
    const transport = new AbortController();
    transport.abort();
    // Malformed-by-type on purpose: `signal` is declared on the optional object, but the route spreads it into the first.
    const required = { runId: run.id, toolUseId: 'call-1', toolId: 'ok-tool', principal: { id: 'user-1' }, input: {}, signal: transport.signal };

    const result = await bridge.execute(required);

    expect(result.status).toBe('cancelled');
    expect(handler).not.toHaveBeenCalled();
  });
});

it('a mixed batch emits a failed tool_result with all per-item evidence', async () => {
  const output = { batch: true, outcome: 'partial_failure', results: [{ index: 0, ok: true, result: 'edited' }, { index: 1, ok: false, error: 'missing' }] };
  const registry = createToolRegistry({});
  registry.register({ descriptor: { id: 'edit_batch', inputSchema: NO_INPUT_SCHEMA }, policy: { authorize: () => 'allow' }, handler: async () => output });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'batch' });
  const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: createToolExecutor({ registry }) });
  await bridge.execute({ runId: run.id, toolUseId: 'batch-1', toolId: 'edit_batch', principal: { id: 'human' }, input: {} });
  await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
  const events = (await collectEvents(lifecycle, run.id)).filter(event => event.kind === 'agent').map(event => event.payload);
  expect(events).toContainEqual({ type: 'tool_result', toolUseId: 'batch-1', content: JSON.stringify(output), isError: true });
});

describe('DelegatedToolBridge remote tool RPC failures', () => {
  function rpcError(code: string): Error {
    return Object.assign(new Error(`rpc ${code}`), { name: 'ToolRpcError', code });
  }
  async function resultFor(error: Error): Promise<RunAgentPayload | undefined> {
    const toolExecutor: ToolExecutor = {
      execute: vi.fn(async () => { throw error; }),
      resumeConfirmation: vi.fn(),
      cancel: vi.fn(),
      getAuditRecord: vi.fn(() => null),
    };
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });
    await expect(bridge.execute({ runId: run.id, toolUseId: 'call-1', toolId: 'write', principal: { id: 'user-1' }, input: {} })).rejects.toBe(error);
    const events = (await collectEvents(lifecycle, run.id)).filter((event) => event.kind === 'agent').map((event) => event.payload as RunAgentPayload);
    return events.find((event) => event.type === 'tool_result');
  }

  it('marks a call whose remote outcome is unknown with outcome "unknown" and the shared unknown-mutation text', async () => {
    expect(await resultFor(rpcError('TOOL_OUTCOME_UNKNOWN'))).toEqual({
      type: 'tool_result', toolUseId: 'call-1', content: UNKNOWN_MUTATION_ERROR, isError: true, outcome: 'unknown', errorMessage: UNKNOWN_MUTATION_ERROR,
    });
  });

  it('tells the model a never-dispatched call ran nothing, with no unknown outcome', async () => {
    expect(await resultFor(rpcError('TOOL_NOT_DISPATCHED'))).toEqual({
      type: 'tool_result', toolUseId: 'call-1', content: 'The site did not receive this call; nothing ran. You may retry it.', isError: true,
      errorMessage: 'The site did not receive this call; nothing ran. You may retry it.',
    });
  });

  it('keeps the plain message for a ToolRpcError with another code and for a non-RPC error carrying a code', async () => {
    expect(await resultFor(rpcError('OTHER'))).toMatchObject({ content: 'rpc OTHER' });
    expect(await resultFor(Object.assign(new Error('fs'), { code: 'TOOL_OUTCOME_UNKNOWN' }))).toEqual({
      type: 'tool_result', toolUseId: 'call-1', content: 'fs', isError: true, errorMessage: 'fs',
    });
  });
});

describe('DelegatedToolBridge when the failed result cannot be recorded', () => {
  it('logs the class of the tool failure that the recording failure replaces', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const toolExecutor = { execute: async () => { throw new TypeError('private words'); } } as unknown as ToolExecutor;
    const real = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const refused = new RangeError('log refused');
    const lifecycle: typeof real = { ...real, emit: (args) => (args.input.data as { type?: string }).type === 'tool_result'
      ? Promise.reject(refused) : real.emit(args) };
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
    const { run } = await lifecycle.start({ contextRef: 'delegated-tools' });

    await expect(bridge.execute({ runId: run.id, toolUseId: 'call', toolId: 'probe', principal: { id: 'user-1' }, input: {} })).rejects.toBe(refused);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).toContain('a tool failed and its result could not be recorded');
    expect(JSON.stringify(warn.mock.calls)).toContain('TypeError');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private words');
    warn.mockRestore();
  });
});
