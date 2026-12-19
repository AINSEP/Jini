import { createExecuteDelegatedToolTool } from '../tools/delegated-tool.js';
import { expect, it } from 'vitest';
import { handleToolCall, type McpToolContext, type McpToolDef } from '../tool-protocol.js';

const inputSchema: McpToolDef['inputSchema'] = { type: 'object', required: ['path'], properties: { path: { type: 'string' } } };

function fixture(deleteApproval: NonNullable<McpToolContext['deleteApproval']>) {
  const seen: unknown[] = [];
  const tool: McpToolDef = { name: 'remove', description: 'Delete', inputSchema,
    handler: ({ args }) => { seen.push(args.path); return {}; } };
  const ctx = { baseUrl: 'http://localhost', fetchImpl: fetch, deleteApproval };
  return { seen, call: (path: unknown) => handleToolCall({ name: tool.name, tools: new Map([[tool.name, tool]]), ctx }, { rawArgs: { path } }) };
}

it('refuses before the handler and carries typed cancellation to the model', async () => {
  const { seen, call } = fixture(async () => [{ path: 'a', status: 'cancelled', code: 'CANCELLED' }]);
  const result = await call('a');
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result.content)).toContain('CANCELLED');
  expect(seen).toEqual([]);
});

it('validates before approval and revalidates each approved single input', async () => {
  const requests: unknown[] = [];
  const { seen, call } = fixture(async (request, execute) => {
    requests.push(request.input);
    await expect(execute({ path: 1 })).rejects.toThrow();
    await execute({ path: '/workspace/a' });
    return [{ path: 'a', status: 'deleted' }];
  });
  expect((await call({})).isError).toBe(true);
  expect(requests).toEqual([]);
  expect((await call('a')).isError).toBeFalsy();
  expect(requests).toEqual([{ path: 'a' }]);
  expect(seen).toEqual(['/workspace/a']);
});

it('gates a delegated tool by canonical destination before its authenticated dispatcher', async () => {
  const invoked: unknown[] = [];
  const tool = createExecuteDelegatedToolTool({ runId: 'run' }, {
    dispatch: async call => { invoked.push(call); return {}; },
  });
  const proposals: unknown[] = [];
  const ctx: McpToolContext = { baseUrl: 'http://localhost', fetchImpl: fetch, deleteApproval: async request => {
    proposals.push(request);
    return [{ path: 'a', status: 'error', code: 'DENIED' }];
  } };
  const rawArgs = { toolId: 'remove', input: { path: 'a' } };
  const result = await handleToolCall({ name: tool.name, tools: new Map([[tool.name, tool]]), ctx }, { rawArgs });
  expect(result.isError).toBe(true);
  expect(proposals).toEqual([{ name: 'remove', input: { path: 'a' } }]);
  expect(invoked).toEqual([]);
});
