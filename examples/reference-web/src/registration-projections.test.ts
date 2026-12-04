import { expect, it, vi } from 'vitest';
import { projectAgUiRegistration, projectWebMcpRegistration } from '@jini-ai/agentic/core';
import { buildDomainRegistrations, createToolRegistry, type ToolProjectionInput } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { buildToolIndex, handleToolCall, projectMcpRegistration, toolsToList } from '@jini-ai/mcp';

const id = 'site_power';
const inputSchema = {
  type: 'object', properties: { action: { type: 'string', enum: ['start', 'stop', 'restart'] } },
  required: ['action'], additionalProperties: false,
};
const input = { action: 'restart' };

function bindApprovedWrite() {
  const handler = vi.fn(async () => ({ operationId: 'operation-1' }));
  const base = buildDomainRegistrations({
    domain: 'sites', catalogModule: 'sites/tools',
    catalog: new Map([[id, { name: id, description: 'Change site power', sideEffects: 'mutates-durable-state' as const,
      authorization: { permission: 'sites.manage' }, inputSchema, metadata: { callerScope: 'host' as const } }]]),
    derivedRisk: new Map([[id, 'mutates-durable-state']]), handlers: { [id]: handler },
  })[0]!;
  const registration = { ...base, descriptor: { ...base.descriptor, requiresConfirmation: true } };
  const registry = createToolRegistry({});
  registry.register(registration);
  const onConfirm = vi.fn(() => 'confirm' as const);
  const executor = createToolExecutor({ registry }, { delegate: { onConfirm } });
  const invoke: ToolProjectionInput['invoke'] = async ({ toolId, input }) => {
    const result = await executor.execute({ toolId, input, principal: { id: 'operator' }, run: { id: 'run-1' } });
    expect(result.status).toBe('completed');
    return result.output;
  };
  return { projection: { registration, admit: () => true, invoke }, onConfirm, handler };
}

it('MCP, AG-UI and WebMCP preserve one schema and go through the same approval gate and handler', async () => {
  const { projection, onConfirm, handler } = bindApprovedWrite();
  const mcp = projectMcpRegistration(projection)!;
  const agUi = projectAgUiRegistration(projection)!;
  const webMcp = projectWebMcpRegistration(projection)!;
  const tools = buildToolIndex({ tools: [mcp] });
  const ctx = { baseUrl: 'http://localhost', fetchImpl: vi.fn<typeof fetch>() };
  expect(toolsToList({ tools: [mcp] })[0]?.inputSchema).toEqual(inputSchema);
  expect(agUi.tool.parameters).toBe(inputSchema);
  expect(webMcp.inputSchema).toBe(inputSchema);
  expect((await handleToolCall({ name: id, tools, ctx }, { rawArgs: input })).content)
    .toEqual([{ type: 'text', text: '{"operationId":"operation-1"}' }]);
  await expect(agUi.execute(input)).resolves.toEqual({ operationId: 'operation-1' });
  await expect(webMcp.execute(input)).resolves.toEqual({ operationId: 'operation-1' });
  expect(onConfirm).toHaveBeenCalledTimes(3);
  expect(handler.mock.calls).toHaveLength(3);
});
