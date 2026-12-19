import { createToolRegistry, ToolInputError } from '@jini-ai/core';
import type { ToolGapsToolDeps } from '@jini-ai/core/contracts/site/assistant-host-ports';
import type { ToolGapEntry } from '@jini-ai/core/contracts/site/daemon-tool-audit';
import { describe, expect, it, vi } from 'vitest';
import {
  buildToolGapsRegistrations,
  toolGapsAgentToolCatalog,
  toolGapsDerivedRisk,
} from '../tool-registrations.js';

const required = { workspaceId: 'workspace', ownerPrincipalId: Promise.resolve('owner') };
const context = {
  executionId: 'execution', run: { id: 'run' }, principal: { id: 'owner' },
  signal: new AbortController().signal, input: {},
};

function setup(deps: ToolGapsToolDeps = required) {
  const [registration] = buildToolGapsRegistrations(deps);
  const registry = createToolRegistry({});
  registry.register(registration!);
  return { registration: registration!, registry };
}

describe('tool_gaps_list', () => {
  it('publishes exactly one read-only tool with no arguments and system.read metadata', () => {
    const { registry } = setup();
    const inputSchema = { type: 'object', properties: {}, additionalProperties: false };
    expect(toolGapsAgentToolCatalog).toEqual([{
      name: 'tool_gaps_list', description: expect.stringContaining('redacted summary'),
      purpose: 'List recent native-tool audit entries and tool gaps.',
      sideEffects: 'none', authorization: { permission: 'system.read' }, inputSchema,
    }]);
    expect([...toolGapsDerivedRisk]).toEqual([['tool_gaps_list', 'none']]);
    expect(registry.list({})).toEqual([{
      id: 'tool_gaps_list', description: toolGapsAgentToolCatalog[0]!.description,
      purpose: toolGapsAgentToolCatalog[0]!.purpose,
      readOnly: true, sideEffects: 'none', inputSchema,
    }]);
  });

  it('awaits the current owner and denies other principals before a read, including direct invocation', async () => {
    const list = vi.fn(async () => []);
    let resolveOwner!: (owner: string) => void;
    const ownerPrincipalId = new Promise<string>(resolve => { resolveOwner = resolve; });
    const [registration] = buildToolGapsRegistrations({
      ...required, ownerPrincipalId, toolGaps: { list },
    });
    const caller = { ...context, principal: { id: 'another-admin' } };
    const policy = registration!.policy.authorize({ ...caller, tool: registration!.descriptor });
    const directCall = registration!.handler(caller);
    expect(list).not.toHaveBeenCalled();
    resolveOwner('owner');

    await expect(policy).resolves.toBe('deny');
    await expect(directCall).rejects.toThrow(new ToolInputError({ message: 'Only the owner can read tool gaps.' }));
    expect(list).not.toHaveBeenCalled();
  });

  it('returns the shared reader rows using trusted scope and default paging', async () => {
    const entry: ToolGapEntry = {
      id: 'gap', at: '2026-01-01T00:00:00Z', site: 'site', chatId: 'chat', runId: 'run',
      provider: 'agent', toolUsed: 'shell', summary: '[redacted]', type: 'tool_gap', gapLine: null,
    };
    const list = vi.fn(async () => [entry]);
    const { registration } = setup({ ...required, toolGaps: { list } });

    await expect(registration.policy.authorize({ ...context, tool: registration.descriptor })).resolves.toBe('allow');
    await expect(registration.handler(context)).resolves.toEqual({ entries: [entry] });
    expect(list).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace', principalId: 'owner' }, {});
  });

  it('reports missing storage to the owner', async () => {
    const { registration } = setup();
    await expect(registration.handler(context))
      .rejects.toThrow(new ToolInputError({ message: 'Tool gap audit storage is unavailable.' }));
  });

  it('rejects model-supplied scope and limit before reading', async () => {
    const list = vi.fn(async () => []);
    const { registration } = setup({ ...required, toolGaps: { list } });
    await expect(registration.handler({ ...context, input: { workspaceId: 'other', limit: 200 } }))
      .rejects.toThrow(ToolInputError);
    expect(list).not.toHaveBeenCalled();
  });

  it('accepts host catalog copy and tool metadata without changing the tool identity', () => {
    const metadata = { search: { keywords: 'fallback audit' } };
    const [registration] = buildToolGapsRegistrations(required, {
      description: 'Read the owner audit.',
      metadata: { tool_gaps_list: metadata },
    });
    expect(registration!.descriptor).toMatchObject({
      id: 'tool_gaps_list', description: 'Read the owner audit.', metadata,
    });
    expect(toolGapsAgentToolCatalog[0]!.description).not.toBe('Read the owner audit.');
  });
});
