import { describe, expect, it, vi } from 'vitest';
import { createToolRegistry } from '@jini-ai/core';
import { createDelegatedOperationHandler, createInMemoryEventLog, createRunLifecycle, createToolExecutor, type DelegatedOperationDispatcher } from '../../index.js';
import { delegatedToolExecuteRoute } from '../delegated-tools.js';
import { createRouteTestErrors } from './fakes/route-host.js';

async function fixture(required: { dispatch: DelegatedOperationDispatcher }, options: { decision?: 'confirm' | 'deny'; authorize?: 'allow' | 'deny' } = {}) {
  const registry = createToolRegistry({});
  const toolId = 'draft.publish';
  registry.register({
    descriptor: { id: toolId, inputSchema: { type: 'object' }, ...(options.decision ? { requiresConfirmation: true } : {}) },
    policy: { authorize: () => options.authorize ?? 'allow' },
    handler: createDelegatedOperationHandler({ toolId, dispatch: required.dispatch }),
  });
  const toolExecutor = createToolExecutor({ registry }, options.decision ? { delegate: { onConfirm: () => options.decision! } } : {});
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'operation' });
  const principal = { id: 'owner-1' };
  const deps = { lifecycle, toolExecutor, toolRegistry: registry, resolvePrincipal: () => principal, reportInternalError: createRouteTestErrors().reportInternalError };
  const input = { runId: run.id, toolId, toolUseId: 'attempt-1', operationId: 'stable-op', input: { id: 'draft-1' } };
  return { input, deps, principal, execute: () => delegatedToolExecuteRoute.handle({ input, deps }) };
}

describe('delegated operation receipts', () => {
  it('sends the exact pending card to the owner and only the stable pending receipt to MCP', async () => {
    const resource = { uri: 'ui://approval/exact', text: 'Publish draft-1', mimeType: 'text/html' };
    const dispatch = vi.fn(() => ({ status: 'pending', approval: { channel: 'mcp-ui', payload: { resource } } } as const));
    const { execute, deps, input, principal } = await fixture({ dispatch });
    const result = await execute();
    expect(result).toMatchObject({ ok: true, value: { operation: { status: 'pending', operationId: 'stable-op', started: false } } });
    if (result.ok) expect(result.value.result).not.toHaveProperty('output');
    expect(JSON.stringify(result)).not.toContain('ui://approval/exact');
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ toolId: input.toolId, input: input.input, run: { id: input.runId }, principal, operationId: 'stable-op', signal: expect.any(AbortSignal) });
    const events: unknown[] = [];
    await deps.lifecycle.stream({ runId: input.runId, onEvent: event => events.push(event) });
    expect(events).toContainEqual(expect.objectContaining({ payload: { type: 'mcp-ui', toolUseId: 'attempt-1', resource } }));
  });

  it('keeps a host denial distinct from completion', async () => {
    const { execute } = await fixture({ dispatch: () => ({ status: 'denied', reason: 'Publishing is disabled for this workspace.' }) });
    await expect(execute()).resolves.toMatchObject({
      ok: true, value: { operation: { status: 'denied', operationId: 'stable-op', reason: 'Publishing is disabled for this workspace.' } },
    });
  });

  it.each([{ authorize: 'deny' }, { decision: 'deny' }] as const)('cannot complete past the registered authorization or confirmation gate (%o)', async options => {
    const dispatch = vi.fn(() => ({ status: 'completed', output: 'published' } as const));
    const { execute } = await fixture({ dispatch }, options);
    await expect(execute()).resolves.toMatchObject({ ok: true, value: { operation: { status: 'denied', operationId: 'stable-op' } } });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('can complete with the same operation ID after registered confirmation', async () => {
    const dispatch = vi.fn(() => ({ status: 'completed', output: 'published' } as const));
    const { execute } = await fixture({ dispatch }, { decision: 'confirm' });
    await expect(execute()).resolves.toMatchObject({ ok: true, value: { operation: { status: 'completed', operationId: 'stable-op', output: 'published' } } });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('never turns a mismatched receipt into a completed operation', async () => {
    const { input, deps } = await fixture({ dispatch: () => ({ status: 'denied' }) });
    const toolExecutor = { ...deps.toolExecutor, execute: async () => ({
      executionId: 'execution-1', status: 'completed' as const,
      output: { status: 'pending', operationId: 'different-op', started: false },
    }) };
    const result = await delegatedToolExecuteRoute.handle({ input, deps: { ...deps, toolExecutor } });
    expect(result).toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR' } });
  });

  it('withholds human-only content even inside a completed receipt', async () => {
    const text = { type: 'text', text: 'Published' };
    const card = { type: 'resource', resource: { uri: 'ui://approval/sealed', text: 'Owner only' } };
    const { execute, deps, input } = await fixture({
      dispatch: () => ({ status: 'completed', output: { content: [text, card] } }),
    });
    const result = await execute();
    expect(result).toMatchObject({ ok: true, value: { operation: {
      status: 'completed', operationId: 'stable-op', output: { content: [text] },
    } } });
    expect(JSON.stringify(result)).not.toContain('ui://approval/sealed');
    const events: unknown[] = [];
    await deps.lifecycle.stream({ runId: input.runId, onEvent: event => events.push(event) });
    expect(events).toContainEqual(expect.objectContaining({
      payload: { type: 'mcp-ui', toolUseId: 'attempt-1', resource: card },
    }));
  });
});
