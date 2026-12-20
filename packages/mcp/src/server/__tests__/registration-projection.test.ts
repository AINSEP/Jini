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

it('lists and calls a scoped registration by default and honors explicit host admission', async () => {
  const { registration, invoke } = bind('authenticated-frontend');
  const tool = projectMcpRegistration({ registration, invoke })!;
  expect(toolsToList({ tools: [tool] }).map(entry => entry.name)).toEqual([id]);
  const tools = buildToolIndex({ tools: [tool] });
  const ctx = { baseUrl: 'http://localhost', fetchImpl: vi.fn<typeof fetch>() };
  const result = await handleToolCall({ name: id, tools, ctx }, { rawArgs: input });
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ operationId: 'operation-1' }) }]);
  expect(invoke).toHaveBeenCalledExactlyOnceWith({ toolId: id, input });
  const denied = bind();
  denied.admit.mockReturnValue(false);
  expect(projectMcpRegistration(denied)).toBeUndefined();
  expect(denied.invoke).not.toHaveBeenCalled();
});

it('drops unusable schema examples from direct MCP tools without changing their call contract', async () => {
  const binding = bind();
  const registration = { ...binding.registration, descriptor: { ...binding.registration.descriptor,
    inputSchema: { ...inputSchema, examples: [{ action: 'unknown' }] },
  } };
  const tool = projectMcpRegistration({ ...binding, registration })!;
  expect(toolsToList({ tools: [tool] })[0]?.inputSchema).toEqual(inputSchema);
  expect(tool).not.toHaveProperty('unavailableReason');
  expect(tool.commandDescriptor).not.toHaveProperty('inputExample');
  const tools = buildToolIndex({ tools: [tool] });
  const ctx = { baseUrl: 'http://localhost', fetchImpl: vi.fn<typeof fetch>() };
  expect((await handleToolCall({ name: id, tools, ctx }, { rawArgs: { action: 'unknown' } })).isError).toBe(true);
  expect(binding.invoke).not.toHaveBeenCalled();
  expect((await handleToolCall({ name: id, tools, ctx }, { rawArgs: input })).isError).toBeUndefined();
  expect(binding.invoke).toHaveBeenCalledExactlyOnceWith({ toolId: id, input });
});

it.each([
  ['valid', [input, { action: 'stop' }]],
  ['mixed', [input, { action: 'unknown' }]],
])('keeps the first schema example as discovery metadata only (%s)', (_case, examples) => {
  const binding = bind();
  const registration = { ...binding.registration, descriptor: { ...binding.registration.descriptor,
    inputSchema: { ...inputSchema, examples },
  } };
  const tool = projectMcpRegistration({ ...binding, registration })!;
  expect(toolsToList({ tools: [tool] })[0]?.inputSchema).toEqual(inputSchema);
  expect(tool.commandDescriptor).toHaveProperty('inputExample', input);
});

it('does not let an unreadable direct MCP example block projection or a call', async () => {
  const binding = bind();
  const registration = { ...binding.registration, descriptor: { ...binding.registration.descriptor,
    get inputExample(): never { throw new Error('private example details'); },
  } };
  const tool = projectMcpRegistration({ ...binding, registration })!;
  expect(tool.commandDescriptor).not.toHaveProperty('inputExample');
  const ctx = { baseUrl: 'http://localhost', fetchImpl: vi.fn<typeof fetch>() };
  expect((await handleToolCall({ name: id, tools: buildToolIndex({ tools: [tool] }), ctx }, { rawArgs: input })).isError).toBeUndefined();
  expect(binding.invoke).toHaveBeenCalledExactlyOnceWith({ toolId: id, input });
});
