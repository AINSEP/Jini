import { createMcpToolServer, type McpTransportLike } from '../tool-server.js';
import { createToolServerCapture } from './tool-server-capture.fixture.js';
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

it.each([true, false])('lists one-call delete guidance only with approval configured (%s)', async hasDeleteApproval => {
  const capture = createToolServerCapture();
  const tools: McpToolDef[] = [
    { name: 'remove', description: 'Delete files', inputSchema: { type: 'object',
      properties: { paths: { type: 'array', items: { type: 'string' } } } }, handler: () => ({}) },
    { name: 'read', description: 'Read a file', inputSchema, annotations: { readOnlyHint: true }, handler: () => ({}) },
  ];
  await createMcpToolServer({ name: 'tests', version: '1', tools, resolveBaseUrl: () => 'http://localhost' }, {
    createServer: () => capture.server,
    ...(hasDeleteApproval ? { deleteApproval: async () => null } : {}),
  }).run({ transport: { close: async () => {} } });

  const listed = (await capture.list()).tools;
  expect(listed.find(tool => tool.name === 'remove')?.description).toBe(hasDeleteApproval
    ? 'Delete files\nFor a delete tool that accepts multiple paths, pass every path you intend to delete in one call so the approval card can list them together.'
    : 'Delete files');
  expect(listed.find(tool => tool.name === 'read')?.description).toBe('Read a file');
});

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

it.each(['disconnect', 'cancel'])('withdraws a pending request on %s and rejects a late dispatch', async event => {
  const capture = createToolServerCapture();
  const transport: McpTransportLike = { close: async () => {} };
  const controller = new AbortController();
  const effects: unknown[] = [];
  const tool: McpToolDef = { name: 'remove', description: 'Remove', inputSchema, handler: ({ args }) => effects.push(args) };
  let opened!: () => void;
  const waiting = new Promise<void>(resolve => { opened = resolve; });
  let refused = false;
  await createMcpToolServer({ name: 'tests', version: '1', tools: [tool], resolveBaseUrl: () => 'http://localhost' }, {
    createServer: () => capture.server,
    deleteApproval: async ({ signal }, execute) => {
      opened();
      await new Promise(resolve => signal!.addEventListener('abort', resolve, { once: true }));
      await execute({ path: 'a' }).catch(() => { refused = true; });
      return [{ path: 'a', status: 'cancelled' }];
    },
  }).run({ transport });
  const pending = capture.call('remove', { path: 'a' }, event === 'cancel' ? controller.signal : undefined);
  await waiting;
  if (event === 'cancel') controller.abort();
  else transport.onclose!();
  expect(await pending).toMatchObject({ isError: true });
  expect(refused).toBe(true);
  expect(effects).toEqual([]);
});
