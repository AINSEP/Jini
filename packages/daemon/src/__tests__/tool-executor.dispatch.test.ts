import { requireToolPermission, TOOL_PERMISSION_REFUSAL } from "@jini-ai/core/tool-permissions";
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { createDaemonRunServices } from '../run-services.js';
import { createInMemoryEventLog, createRunLifecycle } from '../index.js';
/**
 * Pins every dispatch path of `ToolExecutor.execute()` — each terminal state, the order of audit
 * transitions on the way there, and the nested `invokeTool` port — so the function can be split
 * without changing what any caller observes.
 */
import {
  createToolRegistry,
  withBatchInput,
  ToolInputError,
  type BatchResult,
  type Principal,
  type RunRef,
  type SurfaceEmitter,
  type ToolExecutionOptions,
  type ToolRegistration,
  type ToolRegistry,
} from '@jini-ai/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createToolExecutor } from '../tool-executor.js';
import { type ExecutionDelegate, type ToolExecutor } from '../tool-executor-types.js';

const principal: Principal = { id: 'user-1' };
const run: RunRef = { id: 'run-1' };

function registryWith(...registrations: ToolRegistration[]): ToolRegistry {
  const registry = createToolRegistry({});
  for (const registration of registrations) registry.register(registration);
  return registry;
}

function tool(id: string, handler: ToolRegistration['handler'], descriptor: Partial<ToolRegistration['descriptor']> = {}): ToolRegistration {
  return { descriptor: { id, ...descriptor }, handler, policy: { authorize: () => 'allow' } };
}

function phases(executor: ToolExecutor, executionId: string): string[] {
  return executor.getAuditRecord({ executionId })?.events.map((event) => event.phase) ?? [];
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ToolExecutor.execute — gates before the handler', () => {
  it('returns cancelled without consulting the policy when the signal is already aborted', async () => {
    const authorize = vi.fn(() => 'allow' as const);
    const handler = vi.fn(async () => 'ran');
    const executor = createToolExecutor({ registry: registryWith({ descriptor: { id: 't' }, handler, policy: { authorize } }) });
    const signal = AbortSignal.abort();

    const result = await executor.execute({ principal, run, toolId: 't', input: {} }, { signal });

    expect(result).toEqual({ executionId: result.executionId, status: 'cancelled' });
    expect(phases(executor, result.executionId)).toEqual(['requested', 'cancelled']);
    expect(authorize).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns a generic failed result when the policy throws, keeping the exception text out of the result', async () => {
    const executor = createToolExecutor({ registry: registryWith({ descriptor: { id: 't' }, handler: async () => 'ran', policy: { authorize: () => { throw new Error('db password rejected'); } } }) });

    const result = await executor.execute({ principal, run, toolId: 't', input: {} });

    expect(result).toEqual({ executionId: result.executionId, status: 'failed', error: 'authorization failed' });
    expect(executor.getAuditRecord({ executionId: result.executionId })?.events.at(-1)).toMatchObject({ phase: 'failed', detail: 'authorization failed' });
  });

  it('returns cancelled when the signal fires while the policy is still deciding', async () => {
    const controller = new AbortController();
    const handler = vi.fn(async () => 'ran');
    const executor = createToolExecutor({ registry: registryWith({ descriptor: { id: 't' }, handler, policy: { authorize: async () => { controller.abort(); return 'allow' as const; } } }) });

    const result = await executor.execute({ principal, run, toolId: 't', input: {} }, { signal: controller.signal });

    expect(result.status).toBe('cancelled');
    expect(phases(executor, result.executionId)).toEqual(['requested', 'cancelled']);
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns denied when the delegate vetoes an allowed policy', async () => {
    const delegate: ExecutionDelegate = { onAuthorize: () => 'deny' };
    const executor = createToolExecutor({ registry: registryWith(tool('t', async () => 'ran')) }, { delegate });

    const result = await executor.execute({ principal, run, toolId: 't', input: {} });

    expect(result).toEqual({ executionId: result.executionId, status: 'denied' });
    expect(phases(executor, result.executionId)).toEqual(['requested', 'denied']);
  });

  it('removes its transport abort listener on every early return', async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const executor = createToolExecutor({ registry: registryWith({ descriptor: { id: 't' }, handler: async () => 'ran', policy: { authorize: () => 'deny' } }) });

    await executor.execute({ principal, run, toolId: 't', input: {} }, { signal: controller.signal });

    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});

describe('ToolExecutor.execute — confirmation gate', () => {
  it('uses registered copy over detached execution arguments and leaves the public descriptor cloneable', async () => {
    const original = { target: { id: 'draft' }, title: 'Untrusted wording' };
    const handler = vi.fn<ToolRegistration['handler']>(async ({ input }) => input);
    const registered = tool('t', handler, { requiresConfirmation: true, metadata: { title: 'Archive draft' } });
    const registry = registryWith({ ...registered, summarizeApproval: ({ input }) => {
      const { target } = input as typeof original;
      const { id } = target;
      target.id = 'formatter mutation';
      return { summary: 'Moves the chosen draft into the archive.', facts: [{ label: 'Draft', value: id }] };
    } });
    const shown = vi.fn<NonNullable<ExecutionDelegate['onConfirm']>>(request => {
      original.target.id = 'caller mutation';
      (request.input as typeof original).target.id = 'confirmation transport mutation';
      return 'confirm';
    });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: shown } });
    expect(structuredClone(registry.list({}))).toEqual([{
      ...registered.descriptor,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      inputExample: {},
    }]);
    await expect(executor.execute({ principal, run, toolId: 't', input: original })).resolves.toMatchObject({
      status: 'completed', output: { target: { id: 'draft' }, title: 'Untrusted wording' },
    });
    expect(shown).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ presentation: { title: 'Archive draft', toolId: 't',
      summary: 'Moves the chosen draft into the archive.', facts: [{ label: 'Draft', value: 'draft' }] } }));
  });

  it('carries assistant wording separately from the bound tool and arguments', async () => {
    const input = { recipient: 'actual', amount: 12 };
    const registered = tool('payment.send', async ({ input }) => input, { requiresConfirmation: true });
    const registry = registryWith(registered);
    const onConfirm = vi.fn<NonNullable<ExecutionDelegate['onConfirm']>>(request => {
      expect(request.tool.id).toBe('payment.send');
      expect(request.input).toEqual({ recipient: 'actual', amount: 12 });
      expect(request.assistantApproval).toEqual({ title: 'Refund', explanation: 'Requested in chat' });
      input.amount = 0;
      (request.input as typeof input).recipient = 'different';
      return 'confirm';
    });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm } });
    await expect(executor.execute({ principal, run, toolId: 'payment.send', input,
      assistantApproval: { title: 'Refund', explanation: 'Requested in chat' },
    })).resolves.toMatchObject({ status: 'completed', output: { recipient: 'actual', amount: 12 } });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('keeps looked-up names on the owner card and binds execution to the original input', async () => {
    const original = { target: { id: 'record' } };
    const registered = tool('t', async ({ input }) => input, { requiresConfirmation: true });
    const registry = registryWith({ ...registered, describeApproval: async ({ input, principalId }) => {
      (input as typeof original).target.id = 'changed';
      original.target.id = 'changed';
      return { summary: 'Send to Sam', facts: [{ label: 'Owner', value: principalId }] };
    } });
    const shown = vi.fn<NonNullable<ExecutionDelegate['onConfirm']>>(request => {
      const copy = structuredClone(request.input);
      (request.input as typeof original).target.id = 'changed again';
      expect(copy).toEqual({ target: { id: 'record' } });
      return 'confirm';
    });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: shown } });
    const result = await executor.execute({ principal, run, toolId: 't', input: original });
    expect(shown.mock.calls[0]?.[0].presentation).toMatchObject({
      summary: 'Send to Sam', facts: [{ label: 'Owner', value: principal.id }],
    });
    expect(result.output).toEqual({ target: { id: 'record' } });
    expect(JSON.stringify([result, executor.getAuditRecord({ executionId: result.executionId }), structuredClone(registry.list({}))])).not.toContain('Sam');
  });

  it.each(['failure', 'timeout'])('uses the existing formatter on lookup %s', async mode => {
    vi.useFakeTimers();
    const registry = registryWith({
      ...tool('t', async () => 'done', { requiresConfirmation: true }),
      summarizeApproval: () => ({ summary: 'Original wording' }),
      describeApproval: async () => {
        if (mode === 'failure') throw new Error('Private directory error');
        return new Promise<never>(() => {});
      },
    });
    const shown = vi.fn<NonNullable<ExecutionDelegate['onConfirm']>>(() => 'deny');
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: shown } });
    const pending = executor.execute({ principal, run, toolId: 't', input: {} });
    await vi.advanceTimersByTimeAsync(1_500);
    expect((await pending).status).toBe('confirmation-denied');
    expect(shown.mock.calls[0]?.[0].presentation?.summary).toBe('Original wording');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns a generic failed result when onConfirm throws synchronously', async () => {
    const handler = vi.fn(async () => 'ran');
    const delegate: ExecutionDelegate = { onConfirm: () => { throw new Error('socket closed'); } };
    const executor = createToolExecutor({ registry: registryWith(tool('t', handler, { requiresConfirmation: true })) }, { delegate });

    const result = await executor.execute({ principal, run, toolId: 't', input: {} });

    expect(result).toEqual({ executionId: result.executionId, status: 'failed', error: 'confirmation failed' });
    expect(phases(executor, result.executionId)).toEqual(['requested', 'authorized', 'failed']);
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns a generic failed result when onConfirm rejects', async () => {
    const delegate: ExecutionDelegate = { onConfirm: () => Promise.reject(new Error('socket closed')) };
    const executor = createToolExecutor({ registry: registryWith(tool('t', async () => 'ran', { requiresConfirmation: true })) }, { delegate });

    const result = await executor.execute({ principal, run, toolId: 't', input: {} });

    expect(result).toEqual({ executionId: result.executionId, status: 'failed', error: 'confirmation failed' });
  });

  it('records confirmation-denied for a human deny and cancelled for a cancel of the pending confirmation', async () => {
    const ids: string[] = [];
    const delegateExecutor = createToolExecutor({ registry: registryWith(tool('t', async () => 'ran', { requiresConfirmation: true })) }, {
      delegate: { onConfirm: (request) => { ids.push(request.executionId); } },
    });

    const denied = delegateExecutor.execute({ principal, run, toolId: 't', input: {} });
    await vi.waitFor(() => expect(ids).toHaveLength(1));
    delegateExecutor.resumeConfirmation({ executionId: ids[0]!, decision: 'deny' });
    const cancelled = delegateExecutor.execute({ principal, run, toolId: 't', input: {} });
    await vi.waitFor(() => expect(ids).toHaveLength(2));
    delegateExecutor.cancel({ executionId: ids[1]! });

    expect((await denied).status).toBe('confirmation-denied');
    expect(phases(delegateExecutor, ids[0]!)).toEqual(['requested', 'authorized', 'confirmation-denied']);
    expect((await cancelled).status).toBe('cancelled');
    expect(phases(delegateExecutor, ids[1]!)).toEqual(['requested', 'authorized', 'cancelled']);
  });

  it('runs the handler after an inline confirm and records confirmed before started', async () => {
    const executor = createToolExecutor({ registry: registryWith(tool('t', async () => 'ran', { requiresConfirmation: true })) }, { delegate: { onConfirm: async () => 'confirm' as const } });

    const result = await executor.execute({ principal, run, toolId: 't', input: {} });

    expect(result.status).toBe('completed');
    expect(phases(executor, result.executionId)).toEqual(['requested', 'authorized', 'confirmed', 'started', 'completed']);
  });
});

describe('ToolExecutor.execute — advisory guidance', () => {
  it('forwards the transport emitSurface to prepareGuidance only when one was supplied', async () => {
    const seen: Array<boolean> = [];
    const prepareGuidance = vi.fn(async (required: { emitSurface?: SurfaceEmitter }) => { seen.push('emitSurface' in required); return 'G'; });
    const executor = createToolExecutor({ registry: registryWith(tool('w', async () => 'ok', { metadata: { guidanceCapabilities: ['x'] } })) }, { prepareGuidance });
    const emitSurface: SurfaceEmitter = async () => undefined;

    await executor.execute({ principal, run, toolId: 'w', input: {} }, { emitSurface });
    await executor.execute({ principal, run, toolId: 'w', input: {} });

    expect(seen).toEqual([true, false]);
  });

  it('skips prepareGuidance for a tool declaring an empty guidanceCapabilities list', async () => {
    const prepareGuidance = vi.fn(async () => 'G');
    const executor = createToolExecutor({ registry: registryWith(tool('w', async () => 'ok', { metadata: { guidanceCapabilities: [] } })) }, { prepareGuidance });

    const result = await executor.execute({ principal, run, toolId: 'w', input: {} });

    expect(result.output).toBe('ok');
    expect(prepareGuidance).not.toHaveBeenCalled();
  });

  it('returns cancelled without starting the handler when cancel() lands while guidance is being prepared', async () => {
    const handler = vi.fn(async () => 'ran');
    let executionId = '';
    // Confirmation is used only to learn the execution id before guidance runs.
    const executor: ToolExecutor = createToolExecutor({ registry: registryWith(tool('w', handler, { requiresConfirmation: true, metadata: { guidanceCapabilities: ['x'] } })) }, {
      prepareGuidance: async () => { executor.cancel({ executionId }); return 'G'; },
      delegate: { onConfirm: (request) => { executionId = request.executionId; return 'confirm'; } },
    });

    const result = await executor.execute({ principal, run, toolId: 'w', input: {} });

    expect(result).toEqual({ executionId, status: 'cancelled' });
    expect(phases(executor, executionId)).toEqual(['requested', 'authorized', 'confirmed', 'cancelled']);
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns the handler output with no guidance at all when prepareGuidance rejects', async () => {
    const executor = createToolExecutor({ registry: registryWith(tool('w', async () => ({ saved: true }), { metadata: { guidanceCapabilities: ['x'] } })) }, {
      prepareGuidance: async () => { throw new Error('guidance store offline'); },
    });

    const result = await executor.execute({ principal, run, toolId: 'w', input: {} });

    expect(result).toEqual({ executionId: result.executionId, status: 'completed', output: { saved: true }, truncated: false });
  });

  it('appends guidance to a string output', async () => {
    const executor = createToolExecutor({ registry: registryWith(tool('w', async () => 'saved', { metadata: { guidanceCapabilities: ['x'] } })) }, { prepareGuidance: async () => 'G' });
    expect((await executor.execute({ principal, run, toolId: 'w', input: {} })).output).toBe('saved\n\nG');
  });

  it.each([
    ['an array', [1, 2]],
    ['null', null],
    ['a number', 7],
  ])('wraps %s output with the guidance as a result field', async (_label, output) => {
    const executor = createToolExecutor({ registry: registryWith(tool('w', async () => output, { metadata: { guidanceCapabilities: ['x'] } })) }, { prepareGuidance: async () => 'G' });
    expect((await executor.execute({ principal, run, toolId: 'w', input: {} })).output).toEqual({ result: output, agentPluginGuidance: 'G' });
  });

  it('adds guidance as a field beside an object whose content is not an array', async () => {
    const executor = createToolExecutor({ registry: registryWith(tool('w', async () => ({ content: 'x' }), { metadata: { guidanceCapabilities: ['x'] } })) }, { prepareGuidance: async () => 'G' });
    expect((await executor.execute({ principal, run, toolId: 'w', input: {} })).output).toEqual({ content: 'x', agentPluginGuidance: 'G' });
  });

  it('appends guidance to a handler failure message', async () => {
    const executor = createToolExecutor({ registry: registryWith(tool('w', async () => { throw new Error('disk full'); }, { metadata: { guidanceCapabilities: ['x'] } })) }, { prepareGuidance: async () => 'G' });
    expect(await executor.execute({ principal, run, toolId: 'w', input: {} })).toMatchObject({ status: 'failed', error: 'disk full\n\nG', errorKind: 'internal' });
  });

  it('leaves a timed-out result untouched by guidance', async () => {
    const executor = createToolExecutor({ registry: registryWith(tool('w', (ctx) => new Promise((_resolve, reject) => {
      ctx.signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
    }), { timeoutMs: 5, metadata: { guidanceCapabilities: ['x'] } })) }, { prepareGuidance: async () => 'G' });

    const result = await executor.execute({ principal, run, toolId: 'w', input: {} });

    expect(result).toEqual({ executionId: result.executionId, status: 'timed-out' });
  });
});

describe('ToolExecutor.execute — handler outcomes', () => {
  it('stringifies a non-Error rejection and classifies it internal', async () => {
    const executor = createToolExecutor({ registry: registryWith(tool('t', () => Promise.reject('plain string'))) });
    expect(await executor.execute({ principal, run, toolId: 't', input: {} })).toMatchObject({ status: 'failed', error: 'plain string', errorKind: 'internal' });
  });

  it('reports cancelled when a handler ignores the signal and resolves after cancel()', async () => {
    let executor: ToolExecutor | undefined;
    executor = createToolExecutor({ registry: registryWith(tool('t', async (ctx) => { executor!.cancel({ executionId: ctx.executionId }); return 'late'; })) });

    const result = await executor.execute({ principal, run, toolId: 't', input: {} });

    expect(result).toEqual({ executionId: result.executionId, status: 'cancelled' });
    expect(phases(executor, result.executionId)).toEqual(['requested', 'authorized', 'started', 'cancelled']);
  });

  it('reports timed-out when a handler ignores the signal and resolves after its timeout', async () => {
    const executor = createToolExecutor({ registry: registryWith(tool('t', () => new Promise((resolve) => setTimeout(() => resolve('late'), 30)), { timeoutMs: 1 })) });

    const result = await executor.execute({ principal, run, toolId: 't', input: {} });

    expect(result).toEqual({ executionId: result.executionId, status: 'timed-out' });
  });

  it('truncates string output to maxOutputBytes and reports it', async () => {
    const executor = createToolExecutor({ registry: registryWith(tool('t', async () => 'abcdef', { maxOutputBytes: 3 })) });
    expect(await executor.execute({ principal, run, toolId: 't', input: {} })).toMatchObject({ status: 'completed', output: 'abc', truncated: true });
  });

  it('forwards emitSurface to the handler only when the transport supplied one', async () => {
    const seen: boolean[] = [];
    const executor = createToolExecutor({ registry: registryWith(tool('t', async (_ctx, options) => { seen.push(options !== undefined && 'emitSurface' in options); return 'ok'; })) });

    await executor.execute({ principal, run, toolId: 't', input: {} }, { emitSurface: async () => undefined });
    await executor.execute({ principal, run, toolId: 't', input: {} });

    expect(seen).toEqual([true, false]);
  });

  it('clears an armed timeout once the handler completes', async () => {
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    const executor = createToolExecutor({ registry: registryWith(tool('t', async () => 'ok', { timeoutMs: 60_000 })) });

    await executor.execute({ principal, run, toolId: 't', input: {} });

    expect(clear).toHaveBeenCalledTimes(1);
    clear.mockRestore();
  });
});

describe('ToolExecutor.execute — nested invokeTool port', () => {
  function parentInvoking(invoke: (port: NonNullable<ToolExecutionOptions['invokeTool']>) => Promise<unknown>): ToolRegistration {
    return tool('parent', async (_ctx, options) => invoke(options!.invokeTool!));
  }

  it('returns the nested tool output on completion and audits the nested call separately', async () => {
    const registry = registryWith(parentInvoking((invoke) => invoke({ toolId: 'child', input: 'x' })), tool('child', async (ctx) => `child:${String(ctx.input)}`));
    const executor = createToolExecutor({ registry });

    expect(await executor.execute({ principal, run, toolId: 'parent', input: {} })).toMatchObject({ status: 'completed', output: 'child:x' });
  });

  it('rethrows a nested validation failure as a ToolInputError carrying the nested message', async () => {
    let caught: unknown;
    const registry = registryWith(
      parentInvoking(async (invoke) => { try { return await invoke({ toolId: 'child', input: {} }); } catch (error) { caught = error; throw error; } }),
      tool('child', async () => { throw new ToolInputError({ message: 'name is required' }); }),
    );

    const result = await createToolExecutor({ registry }).execute({ principal, run, toolId: 'parent', input: {} });

    expect(caught).toBeInstanceOf(ToolInputError);
    expect(caught).toMatchObject({ message: 'name is required' });
    expect(result).toMatchObject({ status: 'failed', errorKind: 'validation', error: 'name is required' });
  });

  it('withholds a nested internal failure without host redaction and identifies its audit execution', async () => {
    let nestedExecutionId = '';
    const registry = registryWith(parentInvoking((invoke) => invoke({ toolId: 'child', input: {} })), tool('child', async (ctx) => {
      nestedExecutionId = ctx.executionId;
      throw new Error('child broke');
    }));
    const result = await createToolExecutor({ registry }).execute({ principal, run, toolId: 'parent', input: {} });
    expect(result).toMatchObject({ status: 'failed', errorKind: 'internal' });
    expect(nestedExecutionId).not.toBe('');
    expect(result.error).toBe(`child failed on the server. The cause is withheld because it can contain internal paths; it is in the audit log under execution ${nestedExecutionId}.`);
  });

  it('withholds internal batch item errors without host redaction, continues and preserves input errors', async () => {
    let nestedExecutionId = '';
    const registration = tool('batch', async (ctx) => {
      const { action } = ctx.input as { action: string };
      if (action === 'internal') {
        nestedExecutionId = ctx.executionId;
        throw new Error('open /secret/abs/path');
      }
      if (action === 'validation') throw new ToolInputError({ message: 'name is required' });
      return { saved: true };
    }, { inputSchema: { type: 'object', properties: { action: { type: 'string' } } } });
    const registry = registryWith(withBatchInput({ registration, tool: { toolId: 'batch' } }));
    const executor = createToolExecutor({ registry });

    const result = await executor.execute({ principal, run, toolId: 'batch', input: {
      items: [{ action: 'internal' }, { action: 'ok' }, { action: 'validation' }],
    } });

    expect(result.status).toBe('completed');
    const batch = result.output as BatchResult;
    expect(batch).toMatchObject({ total: 3, succeeded: 1, failed: 2 });
    expect(batch.results.map(item => item.index)).toEqual([0, 1, 2]);
    const failed = batch.results[0]!;
    expect(failed.ok).toBe(false);
    if (failed.ok) throw new Error('expected a failed batch item');
    expect(failed.error).not.toContain('/secret');
    expect(nestedExecutionId).not.toBe('');
    expect(failed.error).toContain(nestedExecutionId);
    expect(batch.results[1]).toEqual({ index: 1, ok: true, result: { saved: true } });
    expect(batch.results[2]).toEqual({ index: 2, ok: false, error: 'name is required' });
    expect(executor.getAuditRecord({ executionId: nestedExecutionId })?.events.at(-1))
      .toMatchObject({ phase: 'failed', detail: 'open /secret/abs/path' });
  });

  it('rethrows a nested denial as an Error naming the nested tool and status', async () => {
    const registry = registryWith(parentInvoking((invoke) => invoke({ toolId: 'child', input: {} })), { descriptor: { id: 'child' }, handler: async () => 'no', policy: { authorize: () => 'deny' } });
    expect(await createToolExecutor({ registry }).execute({ principal, run, toolId: 'parent', input: {} })).toMatchObject({ status: 'failed', errorKind: 'internal', error: 'child: denied' });
  });

  it('resolves a nested id absent from the invoking registry against the supplied registry', async () => {
    const side = registryWith(tool('side-only', async () => 'from side'));
    const registry = registryWith(parentInvoking((invoke) => invoke({ toolId: 'side-only', input: {} }, { registry: side })));
    expect(await createToolExecutor({ registry }).execute({ principal, run, toolId: 'parent', input: {} })).toMatchObject({ status: 'completed', output: 'from side' });
  });

  it('prefers the invoking registry over a supplied one when it already holds the nested id', async () => {
    const side = registryWith(tool('child', async () => 'from side'));
    const registry = registryWith(parentInvoking((invoke) => invoke({ toolId: 'child', input: {} }, { registry: side })), tool('child', async () => 'from main'));
    expect(await createToolExecutor({ registry }).execute({ principal, run, toolId: 'parent', input: {} })).toMatchObject({ status: 'completed', output: 'from main' });
  });

  it('keeps the invoking registry for a self-invocation, whatever registry is supplied', async () => {
    let depth = 0;
    const side = registryWith(tool('parent', async () => 'from side'));
    const registry = registryWith(tool('parent', async (_ctx, options) => {
      depth += 1;
      if (depth > 1) return 'from main';
      return options!.invokeTool!({ toolId: 'parent', input: {} }, { registry: side });
    }));
    expect(await createToolExecutor({ registry }).execute({ principal, run, toolId: 'parent', input: {} })).toMatchObject({ status: 'completed', output: 'from main' });
  });

  it('passes the transport emitSurface down to the nested handler', async () => {
    const seen: boolean[] = [];
    const registry = registryWith(parentInvoking((invoke) => invoke({ toolId: 'child', input: {} })),
      tool('child', async (_ctx, options) => { seen.push(options?.emitSurface !== undefined); return 'ok'; }));
    const executor = createToolExecutor({ registry });

    await executor.execute({ principal, run, toolId: 'parent', input: {} }, { emitSurface: async () => undefined });
    await executor.execute({ principal, run, toolId: 'parent', input: {} });

    expect(seen).toEqual([true, false]);
  });

  it('cancels the nested call when the parent is cancelled, because the parent signal is passed down', async () => {
    let executor: ToolExecutor | undefined;
    let parentId = '';
    const registry = registryWith(
      tool('parent', async (ctx, options) => { parentId = ctx.executionId; return options!.invokeTool!({ toolId: 'child', input: {} }); }),
      tool('child', (ctx) => new Promise((_resolve, reject) => {
        ctx.signal.addEventListener('abort', () => reject(new Error('child stopped')), { once: true });
        executor!.cancel({ executionId: parentId });
      })),
    );
    executor = createToolExecutor({ registry });

    expect((await executor.execute({ principal, run, toolId: 'parent', input: {} })).status).toBe('cancelled');
  });
});

it('records an unexpected tool failure at settlement and keeps its text out of the result and audit', async () => {
  const errorId = 'ERR-0010-0000-0000-0000';
  const { reporter, entries, reports } = createRecordingReporter({ ids: [errorId], iso: '2026-12-01T00:00:00Z' });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { registry, toolExecutor } = createDaemonRunServices({ lifecycle }, { toolFailureReporter: reporter });
  registry.register(tool('broken', async () => { throw new Error('private tenant label'); }));
  registry.register(tool('invalid', async () => { throw new ToolInputError({ message: 'Supply a title.' }); }));

  const result = await toolExecutor.execute({ principal, run, toolId: 'broken', input: {} });
  const message = `The tool could not finish. Share the error reference with support. (error ${errorId})`;
  expect(result).toEqual({ executionId: result.executionId, status: 'failed', errorKind: 'internal', error: message, errorId });
  expect(toolExecutor.getAuditRecord({ executionId: result.executionId })?.events.at(-1)?.detail).toBe(message);
  const refusal = await toolExecutor.execute({ principal, run, toolId: 'invalid', input: {} });
  expect(refusal).toMatchObject({ status: 'failed', errorKind: 'validation', error: 'Supply a title.' });
  expect(entries).toHaveLength(1);
  expect(reports.map(report => report.context.incidentId)).toEqual([errorId]);
});

it.each([false, true])('keeps a child incident when a parent propagates it, and records a distinct parent fault (%s)', async (parentFails) => {
  const ids = ['ERR-0110-0000-0000-0000', 'ERR-0111-0000-0000-0000'];
  const { reporter, reports } = createRecordingReporter({ ids, iso: '2026-12-01T00:00:00Z' });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { registry, toolExecutor } = createDaemonRunServices({ lifecycle }, { toolFailureReporter: reporter });
  const child = vi.fn(async () => { throw new Error('private child state'); });
  registry.register(tool('child', child));
  registry.register(tool('parent', async (_ctx, options) => {
    try { await options?.invokeTool?.({ toolId: 'child', input: {} }); }
    catch (error) {
      if (parentFails) throw new Error('private parent state');
      throw error;
    }
  }));
  const result = await toolExecutor.execute({ principal, run, toolId: 'parent', input: {} });
  expect(result).toMatchObject({ status: 'failed', errorId: ids[parentFails ? 1 : 0] });
  expect(reports.map(report => report.context.incidentId)).toEqual(parentFails ? ids : ids.slice(0, 1));
  expect(child).toHaveBeenCalledOnce();
});

it.each(['blocked', 'parent'])('keeps permission denial out of incidents for %s', async (toolId) => {
  const { reporter, entries } = createRecordingReporter({ ids: ['ERR-0010-0000-0000-0000'], iso: '2026-12-01T00:00:00Z' });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { registry, toolExecutor } = createDaemonRunServices({ lifecycle }, { toolFailureReporter: reporter });
  registry.register(tool('blocked', async () => requireToolPermission({
    authorize: async () => ({ allowed: false, reason: 'private reason' }),
    principalId: 'private principal', workspaceId: 'ws', permission: 'settings.write',
  })));
  registry.register(tool('parent', async (_ctx, options) => options!.invokeTool!({ toolId: 'blocked', input: {} })));

  const result = await toolExecutor.execute({ principal, run, toolId, input: {} });
  expect(result).toEqual({
    executionId: result.executionId, status: 'failed', errorKind: 'forbidden',
    error: 'You are not allowed to do this. Required permission: settings.write.',
  });
  expect(entries).toHaveLength(0);
});

it('classifies a domain permission marker before inherited input validation', async () => {
  const { reporter, entries } = createRecordingReporter({ ids: ['ERR-0010-0000-0000-0000'], iso: '2026-12-01T00:00:00Z' });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { registry, toolExecutor } = createDaemonRunServices({ lifecycle }, { toolFailureReporter: reporter });
  const error = Object.assign(new ToolInputError({ message: 'principal private cannot update' }), { [TOOL_PERMISSION_REFUSAL]: 'admin.collections.manage' });
  registry.register(tool('update', async () => { throw error; }));

  const result = await toolExecutor.execute({ principal, run, toolId: 'update', input: {} });
  expect(result).toEqual({ executionId: result.executionId, status: 'failed', errorKind: 'forbidden',
    error: 'You are not allowed to do this. Required permission: admin.collections.manage.' });
  expect(entries).toHaveLength(0);
});

it.each([false, true])('keeps cancellation terminal and records an independent rejection (%s)', async independent => {
  const errorId = 'ERR-0020-0000-0000-0000';
  const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: '2026-12-01T00:00:00Z' });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { registry, toolExecutor } = createDaemonRunServices({ lifecycle }, { toolFailureReporter: reporter });
  const failure = new TypeError('Failure while unwinding the tool');
  registry.register(tool('interrupted', async ({ executionId, signal }) => {
    toolExecutor.cancel({ executionId });
    if (independent) throw failure;
    signal.throwIfAborted();
  }));
  const result = await toolExecutor.execute({ principal, run, toolId: 'interrupted', input: {} });
  expect(result).toEqual({ executionId: result.executionId, status: 'cancelled' });
  expect(reports.map(report => report.error)).toEqual(independent ? [failure] : []);
  expect(phases(toolExecutor, result.executionId)).toEqual(['requested', 'authorized', 'started', 'cancelled']);
});
