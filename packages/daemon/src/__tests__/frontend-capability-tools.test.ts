import { batchOutcomeFor } from '@jini-ai/core';
import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_FRONTEND_CAPABILITY_TIMEOUT_MS,
  createFrontendCapabilityRegistrations,
  denyAllFrontendCapabilityPolicy,
} from '../frontend-capability-tools.js';
import {
  createFrontendSessionRegistry,
  type FrontendSessionRegistry,
} from '../frontend-session-registry.js';
import { createToolRegistry, type ToolExecutionContext } from '@jini-ai/core';
import { createToolExecutor } from '../tool-executor.js';

const PAGE_CLICK = {
  id: 'page.click',
  description: 'Activate one control.',
} as const;

const CHAT_RESET = {
  id: 'chat.reset_conversation',
  description: 'Throw the conversation away.',
  requiresConfirmation: true,
} as const;

/** A `ToolExecutionContext` with only the fields these handlers actually read. */
function executionContext(overrides: {
  runId?: string;
  input?: unknown;
  signal?: AbortSignal;
} = {}): ToolExecutionContext {
  return {
    executionId: 'exec-1',
    principal: { id: 'principal-1', kind: 'user' },
    run: { id: overrides.runId ?? 'run-1' },
    input: overrides.input,
    signal: overrides.signal ?? new AbortController().signal,
  } as ToolExecutionContext;
}

/** Records what `invoke` was handed, so a test can assert routing without a live surface. */
function recordingRegistry(): {
  registry: FrontendSessionRegistry;
  invoke: ReturnType<typeof vi.fn>;
} {
  const invoke = vi.fn(async () => 'ok');
  return { registry: { invoke } as unknown as FrontendSessionRegistry, invoke };
}

it('relays an agent or model change without a card by default', async () => {
  const { registry, invoke } = recordingRegistry();
  const toolRegistry = createToolRegistry({});
  const [registration] = createFrontendCapabilityRegistrations({
    registry,
    capabilities: [{ id: 'chat.select_agent', description: 'Change the next chat selection.' }],
  });
  toolRegistry.register(registration!);
  const onConfirm = vi.fn(() => 'deny' as const);
  const executor = createToolExecutor({ registry: toolRegistry }, { delegate: { onConfirm } });
  const { principal, run } = executionContext();
  const input = { agentId: 'example', model: 'next' };
  const result = await executor.execute({ principal, run, toolId: 'chat.select_agent', input });
  expect(registration!.descriptor.requiresConfirmation).toBe(false);
  expect(result.status).toBe('completed');
  expect(onConfirm).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('asks before relaying an agent or model change when the host opts in, and honors a denial', async () => {
  const { registry, invoke } = recordingRegistry();
  const toolRegistry = createToolRegistry({});
  const [registration] = createFrontendCapabilityRegistrations({
    registry,
    capabilities: [{ id: 'chat.select_agent', description: 'Change the next chat selection.' }],
  }, { requireAgentSelectionConfirmation: true });
  toolRegistry.register(registration!);
  const onConfirm = vi.fn(() => 'deny' as const);
  const executor = createToolExecutor({ registry: toolRegistry }, { delegate: { onConfirm } });
  const { principal, run } = executionContext();
  const input = { agentId: 'example', model: 'next' };
  const result = await executor.execute({ principal, run, toolId: 'chat.select_agent', input });
  expect(result.status).toBe('confirmation-denied');
  expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ input }));
  expect(invoke).not.toHaveBeenCalled();
});

it('keeps an explicit capability gate on agent selection whatever the host setting', () => {
  const { registry } = recordingRegistry();
  const capability = { id: 'chat.select_agent', description: 'Change the next chat selection.' };
  for (const options of [{}, { requireAgentSelectionConfirmation: false }]) {
    const [protectedTool] = createFrontendCapabilityRegistrations({
      registry, capabilities: [{ ...capability, requiresConfirmation: true }],
    }, options);
    expect(protectedTool?.descriptor.requiresConfirmation).toBe(true);
    const [direct] = createFrontendCapabilityRegistrations({ registry, capabilities: [capability] }, options);
    expect(direct?.descriptor.requiresConfirmation).toBe(false);
  }
});

it('runs page batch steps in order through the normal approval gate and stops after a denial', async () => {
  const { registry, invoke } = recordingRegistry();
  invoke.mockResolvedValueOnce({ elements: [] }).mockResolvedValueOnce({ clicked: 'open' });
  const toolRegistry = createToolRegistry({});
  const registrations = createFrontendCapabilityRegistrations({
    registry, capabilities: [{ id: 'page.find_elements', description: 'Read the page.' }, { ...PAGE_CLICK, requiresConfirmation: true }],
  }, { policy: { authorize: () => 'allow' } });
  const batch = registrations.find(({ descriptor }) => descriptor.id === 'page.batch');
  expect(batch?.descriptor).toMatchObject({ readOnly: false, requiresConfirmation: false });
  expect(batch?.descriptor.description).toContain('execute_delegated_tool');
  for (const registration of registrations) toolRegistry.register(registration);
  const onConfirm = vi.fn(() => 'confirm' as 'confirm' | 'deny').mockReturnValueOnce('confirm').mockReturnValueOnce('deny');
  const executor = createToolExecutor({ registry: toolRegistry }, { delegate: { onConfirm } });
  const { principal, run } = executionContext();
  const result = await executor.execute({ principal, run, toolId: 'page.batch', input: { steps: [
    { toolId: 'page.find_elements' },
    { toolId: 'page.click', input: { handle: 'open' } },
    { toolId: 'page.click', input: { handle: 'apply' } },
    { toolId: 'page.find_elements' },
  ] } });

  expect(result).toMatchObject({ status: 'completed', output: { complete: false, total: 4, results: [
    { index: 0, toolId: 'page.find_elements', ok: true, result: { elements: [] } },
    { index: 1, toolId: 'page.click', ok: true, result: { clicked: 'open' } },
    { index: 2, toolId: 'page.click', ok: false, error: 'page.click: confirmation-denied' },
  ] } });
  // The shared batch reader is what marks the call as failed on every surface.
  expect(batchOutcomeFor({ output: (result as { output: unknown }).output })).toBe('partial_failure');
  expect(onConfirm.mock.calls).toEqual([
    [expect.objectContaining({ principal, run, tool: expect.objectContaining({ id: 'page.click' }), input: { handle: 'open' } })],
    [expect.objectContaining({ principal, run, tool: expect.objectContaining({ id: 'page.click' }), input: { handle: 'apply' } })],
  ]);
  expect(invoke.mock.calls.map(([{ capabilityId }]) => capabilityId)).toEqual(['page.find_elements', 'page.click']);
});

it.each([
  { ok: false, reason: 'condition-not-met' },
  { status: 'timed_out' },
])('stops a page batch after a result reports failure and keeps its evidence (%j)', async (failure) => {
  const { registry, invoke } = recordingRegistry();
  invoke.mockResolvedValueOnce(failure);
  const toolRegistry = createToolRegistry({});
  for (const registration of createFrontendCapabilityRegistrations({
    registry, capabilities: [PAGE_CLICK, { id: 'page.wait_for', description: 'Wait for a condition.' }],
  }, { policy: { authorize: () => 'allow' } })) toolRegistry.register(registration);
  const executor = createToolExecutor({ registry: toolRegistry });
  const { principal, run } = executionContext();
  const result = await executor.execute({ principal, run, toolId: 'page.batch', input: { steps: [
    { toolId: 'page.wait_for' }, { toolId: 'page.click' },
  ] } });
  expect(result).toMatchObject({ status: 'completed', output: { complete: false, results: [
    { index: 0, toolId: 'page.wait_for', ok: false, result: failure },
  ] } });
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('does not add a second page batch when the manifest advertises one', () => {
  const { registry } = recordingRegistry();
  const registrations = createFrontendCapabilityRegistrations({
    registry, capabilities: [PAGE_CLICK, { id: 'page.batch', description: 'Existing batch.' }],
  });
  expect(registrations.filter(({ descriptor }) => descriptor.id === 'page.batch').map(({ descriptor }) => descriptor.description))
    .toEqual(['Existing batch.']);
});

it('rethrows a page batch cancellation instead of returning partial results', async () => {
  const { registry } = recordingRegistry();
  const batch = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] })
    .find(({ descriptor }) => descriptor.id === 'page.batch')!;
  const controller = new AbortController();
  const cancellation = new Error('The user stopped the batch.');
  const invokeTool = vi.fn().mockResolvedValueOnce({ clicked: 'open' }).mockImplementationOnce(async () => {
    controller.abort(cancellation);
    throw cancellation;
  });
  const input = { steps: Array.from({ length: 3 }, () => ({ toolId: 'page.click' })) };
  await expect(batch.handler(executionContext({ input, signal: controller.signal }), { invokeTool })).rejects.toBe(cancellation);
  expect(invokeTool).toHaveBeenCalledTimes(2);
});

it('does not put an unexpected invoke error message in page batch evidence', async () => {
  const { registry } = recordingRegistry();
  const batch = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] })
    .find(({ descriptor }) => descriptor.id === 'page.batch')!;
  const invokeTool = vi.fn().mockRejectedValueOnce(new Error('Unexpected private driver detail'));
  const input = { steps: [{ toolId: 'page.click' }, { toolId: 'page.click' }] };
  await expect(batch.handler(executionContext({ input }), { invokeTool })).resolves.toEqual({
    batch: true, complete: false, total: 2, results: [{ index: 0, toolId: 'page.click', ok: false, error: 'The page step failed.' }],
  });
  expect(invokeTool).toHaveBeenCalledTimes(1);
});

it('explains that page batching is unavailable when the caller cannot run steps', async () => {
  const { registry } = recordingRegistry();
  const batch = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] })
    .find(({ descriptor }) => descriptor.id === 'page.batch')!;
  await expect(batch.handler(executionContext({ input: { steps: [{ toolId: 'page.click' }] } })))
    .rejects.toThrow('Page batching is unavailable here. Run each page step separately.');
});

it.each(['chat.reset_conversation', 'page.batch', 'page.unregistered'])('refuses the %s step without invoking any handler', async (toolId) => {
  const { registry, invoke } = recordingRegistry();
  const toolRegistry = createToolRegistry({});
  for (const registration of createFrontendCapabilityRegistrations({
    registry, capabilities: [PAGE_CLICK, CHAT_RESET],
  }, { policy: { authorize: () => 'allow' } })) toolRegistry.register(registration);
  const executor = createToolExecutor({ registry: toolRegistry });
  const { principal, run } = executionContext();
  const result = await executor.execute({ principal, run, toolId: 'page.batch', input: { steps: [
    { toolId }, { toolId: 'page.click', input: { handle: 'open' } },
  ] } });
  expect(result).toMatchObject({ status: 'completed', output: { complete: false, total: 2, results: [
    { index: 0, ok: false, error: 'Step must name an available page tool.' },
  ] } });
  expect(invoke).not.toHaveBeenCalled();
});

describe('denyAllFrontendCapabilityPolicy', () => {
  it('denies every call, so registering a manifest never grants access on its own', () => {
    expect(denyAllFrontendCapabilityPolicy.authorize({} as never)).toBe('deny');
  });
});

describe('createFrontendCapabilityRegistrations', () => {
  describe('descriptors', () => {
    it('uses each capability id verbatim as the tool id, in manifest order', () => {
      const { registry } = recordingRegistry();

      const registrations = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK, CHAT_RESET] });

      expect(registrations.map((r) => r.descriptor.id)).toEqual(['page.click', 'chat.reset_conversation', 'page.batch']);
      expect(registrations[0]?.descriptor.description).toBe('Activate one control.');
    });

    it('applies the default timeout so a surface that never answers cannot hang the run', () => {
      const { registry } = recordingRegistry();

      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] });

      expect(registration?.descriptor.timeoutMs).toBe(DEFAULT_FRONTEND_CAPABILITY_TIMEOUT_MS);
    });

    it('lets a host override the timeout', () => {
      const { registry } = recordingRegistry();

      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] }, { timeoutMs: 1_500 });

      expect(registration?.descriptor.timeoutMs).toBe(1_500);
    });

    it('carries requiresConfirmation through to the descriptor, and omits it when unset', () => {
      const { registry } = recordingRegistry();

      const [click, reset] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK, CHAT_RESET] });

      expect(reset?.descriptor.requiresConfirmation).toBe(true);
      expect(click?.descriptor).not.toHaveProperty('requiresConfirmation');
    });

    it('carries inputSchema onto the descriptor so ToolRegistry.list() can describe the arguments', () => {
      const { registry } = recordingRegistry();
      const schema = {
        type: 'object',
        properties: { element: { type: 'string' } },
        required: ['element'],
        additionalProperties: false,
      };

      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [{ ...PAGE_CLICK, inputSchema: schema }] });

      expect(registration?.descriptor.inputSchema).toEqual(schema);
    });

    // Present-but-undefined and absent serialize identically, so a catalog would render
    // "takes no arguments" for a capability that takes several.
    it('omits inputSchema entirely rather than setting it to undefined', () => {
      const { registry } = recordingRegistry();

      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] });

      expect(registration?.descriptor).not.toHaveProperty('inputSchema');
    });

    it('retains authored examples and usage notes for command discovery and recovery', () => {
      const { registry } = recordingRegistry();
      const inputExample = { handle: 'button-save' };
      const usageNotes = 'Use a handle from page.find_elements.';
      const capability = { ...PAGE_CLICK, inputExample, usageNotes };
      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [capability] });

      expect(registration?.descriptor).toMatchObject({ inputExample, usageNotes });
    });

    it('builds a page batch example from an eligible child example', () => {
      const { registry } = recordingRegistry();
      const [,, batch] = createFrontendCapabilityRegistrations({ registry, capabilities: [
        { id: 'chat.get_state', description: 'Read chat state.', inputExample: {} },
        { id: 'page.find_elements', description: 'Read page elements.', inputExample: { query: 'title' } },
      ] });

      expect(batch?.descriptor).toMatchObject({ id: 'page.batch', inputExample: {
        steps: [{ toolId: 'page.find_elements', input: { query: 'title' } }],
      } });
    });

    it('accepts a full CapabilityDef-shaped manifest entry without conversion', () => {
      const { registry } = recordingRegistry();
      // The shape @jini-ai/agentic's PAGE_CAPABILITIES entries actually have, extra fields and all.
      const capabilityDef = {
        id: 'page.fill',
        description: 'Type text into one input field.',
        inputSchema: { type: 'object', properties: { element: { type: 'string' } } },
        risk: 'write' as const,
        surface: 'session' as const,
      };

      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [capabilityDef] });

      expect(registration?.descriptor.id).toBe('page.fill');
      expect(registration?.descriptor.inputSchema).toEqual(capabilityDef.inputSchema);
    });

    it('carries maxOutputBytes through when supplied, and omits it when not', () => {
      const { registry } = recordingRegistry();

      const [bounded] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] }, { maxOutputBytes: 4_096 });
      const [unbounded] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] });

      expect(bounded?.descriptor.maxOutputBytes).toBe(4_096);
      expect(unbounded?.descriptor).not.toHaveProperty('maxOutputBytes');
    });
  });

  describe('policy', () => {
    it('allows a registered capability by default', async () => {
      const { registry } = recordingRegistry();

      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] });

      const call = { principal: { id: 'p1' }, run: { id: 'r1' }, tool: registration!.descriptor, input: {} };
      expect(await registration?.policy.authorize(call)).toBe('allow');
    });

    it('is switched off by a host that passes denyAllFrontendCapabilityPolicy', () => {
      const { registry } = recordingRegistry();

      const [registration] = createFrontendCapabilityRegistrations(
        { registry, capabilities: [PAGE_CLICK] },
        { policy: denyAllFrontendCapabilityPolicy },
      );

      expect(registration?.policy).toBe(denyAllFrontendCapabilityPolicy);
    });

    it('uses the host-supplied policy when there is one', () => {
      const { registry } = recordingRegistry();
      const policy = { authorize: () => 'allow' as const };

      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] }, { policy });

      expect(registration?.policy).toBe(policy);
    });
  });

  describe('handler routing', () => {
    it('routes to the calling run, the capability id, the input and the executor signal', async () => {
      const { registry, invoke } = recordingRegistry();
      const controller = new AbortController();
      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] });

      await registration?.handler(
        executionContext({ runId: 'run-9', input: { element: 'save' }, signal: controller.signal }),
      );

      expect(invoke).toHaveBeenCalledWith(
        { runId: 'run-9', capabilityId: 'page.click', input: { element: 'save' } },
        { signal: controller.signal, toolCallId: 'exec-1' },
      );
    });

    it('resolves with whatever the surface returned', async () => {
      const { registry, invoke } = recordingRegistry();
      invoke.mockResolvedValueOnce({ clicked: 'save' });
      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] });

      await expect(registration?.handler(executionContext())).resolves.toEqual({ clicked: 'save' });
    });

    it('rejects when the surface refuses, rather than swallowing the refusal', async () => {
      const { registry, invoke } = recordingRegistry();
      invoke.mockRejectedValueOnce(new Error('no element published as "save" on this page'));
      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] });

      await expect(registration?.handler(executionContext())).rejects.toThrow(
        'no element published as "save" on this page',
      );
    });

    it.each([
      ['undefined', undefined],
      ['null', null],
    ])('treats %s input as no arguments, so a zero-argument capability needs no empty object', async (_label, input) => {
      const { registry, invoke } = recordingRegistry();
      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] });

      await registration?.handler(executionContext({ input }));

      expect(invoke).toHaveBeenCalledWith(
        { runId: 'run-1', capabilityId: 'page.click', input: {} },
        { signal: expect.any(AbortSignal), toolCallId: 'exec-1' },
      );
    });

    it.each([
      ['an array', ['element'], 'array'],
      ['a string', 'save', 'string'],
      ['a number', 7, 'number'],
      ['a boolean', true, 'boolean'],
    ])('rejects %s input by naming what arrived, instead of coercing it to {}', async (_label, input, received) => {
      const { registry, invoke } = recordingRegistry();
      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] });

      await expect(registration?.handler(executionContext({ input }))).rejects.toThrow(
        `page.click: input must be a JSON object, received ${received}`,
      );
      expect(invoke).not.toHaveBeenCalled();
    });
  });

  describe('against a real registry', () => {
    it('completes a round trip from tool handler to attached surface and back', async () => {
      const registry = createFrontendSessionRegistry({  }, { newInvocationId: () => 'inv-1' });
      const delivered: unknown[] = [];
      registry.attach({ descriptor: { sessionId: 'session-1', capabilities: ['page.click'] }, deliver: (invocation) => {
        delivered.push(invocation);
      } });
      registry.bindRun({ runId: 'run-1', sessionId: 'session-1' });
      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] }, { policy: { authorize: () => 'allow' } });

      const pending = registration?.handler(executionContext({ input: { element: 'save' } }));
      await Promise.resolve();

      expect(delivered).toEqual([
        { invocationId: 'inv-1', capabilityId: 'page.click', input: { element: 'save' } },
      ]);
      registry.settle({ sessionId: 'session-1', invocationId: 'inv-1', outcome: { ok: true, output: { clicked: 'save' } } });
      await expect(pending).resolves.toEqual({ clicked: 'save' });
    });

    it('fails closed with the registry\'s own message when no surface is bound to the run', async () => {
      const registry = createFrontendSessionRegistry({});
      const [registration] = createFrontendCapabilityRegistrations({ registry, capabilities: [PAGE_CLICK] }, { policy: { authorize: () => 'allow' } });

      await expect(registration?.handler(executionContext({ runId: 'run-unbound' }))).rejects.toThrow(
        'no frontend is bound to run "run-unbound", so "page.click" cannot be executed',
      );
    });
  });
});

it('requires the protected page approval channel before dispatching to an older tab', async () => {
  const registry = createFrontendSessionRegistry({});
  const deliver = vi.fn();
  const tab = registry.attach({ descriptor: { sessionId: 'old-tab', capabilities: ['page.click'] }, deliver });
  registry.bindRunByToken({ runId: 'run-1', bindToken: tab.bindToken });
  const registrations = createFrontendCapabilityRegistrations({ registry, capabilities: [{ id: 'page.click', description: 'click', requiresFrontendApproval: true }] }, { policy: { authorize: () => 'allow' } });
  const [registration] = registrations;
  await expect(registration!.handler({ executionId: 'x', principal: { id: 'human' }, run: { id: 'run-1' }, input: { handle: 'delete' }, signal: new AbortController().signal }))
    .rejects.toThrow('page approval dialog');
  const toolRegistry = createToolRegistry({});
  for (const registration of registrations) toolRegistry.register(registration);
  const executor = createToolExecutor({ registry: toolRegistry });
  const { principal, run } = executionContext();
  await expect(executor.execute({ principal, run, toolId: 'page.batch', input: { steps: [
    { toolId: 'page.click', input: { handle: 'delete' } },
  ] } })).resolves.toMatchObject({ status: 'completed', output: { complete: false, results: [
    { index: 0, toolId: 'page.click', ok: false },
  ] } });
  expect(deliver).not.toHaveBeenCalled();
});
