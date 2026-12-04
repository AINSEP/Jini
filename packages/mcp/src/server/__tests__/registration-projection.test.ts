import { expect, it, vi } from 'vitest';
import { buildDomainRegistrations } from '@jini-ai/core';
import { buildToolIndex, handleToolCall, projectMcpRegistration, toolsToList } from '../tool-protocol.js';

const id = 'site_power';
const inputSchema = {
  type: 'object', properties: { action: { type: 'string', enum: ['start', 'stop', 'restart'] } },
  required: ['action'], additionalProperties: false,
} as const;
const input = { action: 'restart' };

function bind(callerScope: 'host' | 'authenticated-frontend' = 'host') {
  const handler = vi.fn(async () => ({ operationId: 'operation-1' }));
  const registration = buildDomainRegistrations({
    domain: 'sites', catalogModule: 'sites/tools',
    catalog: new Map([[id, { name: id, description: 'Change site power', sideEffects: 'mutates-durable-state' as const,
      authorization: { permission: 'sites.manage' }, inputSchema, metadata: { callerScope } }]]),
    derivedRisk: new Map([[id, 'mutates-durable-state']]), handlers: { [id]: handler },
  })[0]!;
  const invoke = vi.fn(async ({ toolId, input }: { toolId: string; input: unknown }) => {
    expect(toolId).toBe(id);
    return registration.handler({ executionId: 'call', run: { id: 'run' },
      principal: { id: 'operator' }, input, signal: new AbortController().signal });
  });
  return { registration, invoke, handler, admit: vi.fn(() => true) };
}

it('publishes the registered schema and routes the wire call to the registered handler', async () => {
  const binding = bind();
  const tool = projectMcpRegistration(binding)!;
  const tools = buildToolIndex({ tools: [tool] });
  const ctx = { baseUrl: 'http://localhost', fetchImpl: vi.fn<typeof fetch>() };
  expect(toolsToList({ tools: [tool] })[0]?.inputSchema).toEqual(inputSchema);
  const result = await handleToolCall({ name: id, tools, ctx }, { rawArgs: input });
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ operationId: 'operation-1' }) }]);
  expect(binding.invoke).toHaveBeenCalledWith({ toolId: id, input });
  expect(binding.handler).toHaveBeenCalledTimes(1);
});

it('does not project a frontend-private or denied registration', () => {
  expect(projectMcpRegistration(bind('authenticated-frontend'))).toBeUndefined();
  const denied = bind();
  denied.admit.mockReturnValue(false);
  expect(projectMcpRegistration(denied)).toBeUndefined();
  expect(denied.invoke).not.toHaveBeenCalled();
});
