import { expect, it, vi } from 'vitest';
import * as mcp from '../../index.js';

const command = { id: 'records.open', description: 'Open a record', readOnly: true,
  inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
  inputExample: { id: 'record-example' }, usageNotes: 'Pick a published record ID.' } as const;

function host() {
  return {
    commands: [command],
    catalog: {
      search: () => [{ id: command.id, description: command.description, source: 'fixture', score: 1 }],
      describe: () => command,
    },
    dispatch: vi.fn(async (_call: unknown) => ({ opened: true })),
  };
}

it('uses one bound surface for MCP definitions and API-key dispatch, with signatures and unchanged operation IDs', async () => {
  const adapter = host();
  const surface = mcp.createCommandSurface(adapter);
  expect(surface.tools.map(({ name }) => name)).toEqual(['search_tools', 'describe_tool', 'execute_delegated_tool', 'execute_readonly_delegated_tool']);
  expect(surface.providerTools.map(({ id }) => id)).toEqual(surface.tools.map(({ name }) => name));
  const search = await surface.call({ name: 'search_tools', input: { query: 'open a record' } });
  expect(JSON.parse((search.content[0] as { text: string }).text)).toEqual([expect.objectContaining({ inputSignature: 'id: string' })]);
  const operationId = ' opaque/id.2 ';
  const invalid = await surface.call({ name: 'execute_delegated_tool', input: { toolId: command.id, input: { id: 9 }, operationId } });
  expect(invalid).toMatchObject({ isError: true, structuredContent: { stage: 'invalid_command_arguments', command: { inputExample: command.inputExample } } });
  expect(adapter.dispatch).not.toHaveBeenCalled();
  const valid = await surface.executeTool({ name: 'execute_readonly_delegated_tool', input: { toolId: command.id, input: command.inputExample, operationId } });
  expect(valid).toEqual({ content: '{"opened":true}' });
  expect(adapter.dispatch).toHaveBeenCalledExactlyOnceWith({ toolId: command.id, input: command.inputExample, operationId, requireReadOnly: true });
});

it('does not return recovery or dispatch for a host-denied, missing, or non-read-only command', async () => {
  const adapter = host();
  const write = { ...command, readOnly: false };
  const surface = mcp.createCommandSurface({ ...adapter, commands: [write], admit: () => false });
  for (const name of ['execute_delegated_tool', 'execute_readonly_delegated_tool']) {
    const result = await surface.call({ name, input: { toolId: command.id, input: {} } });
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: 'This command is unavailable for this caller.' }] });
  }
  expect(adapter.dispatch).not.toHaveBeenCalled();
});

it('rejects registries with missing or invalid command examples', () => {
  const adapter = host();
  const { inputExample: _example, ...missing } = command;
  expect(() => mcp.createCommandSurface({ ...adapter, commands: [missing] })).toThrow('records.open');
  expect(() => mcp.createCommandSurface({ ...adapter, commands: [{ ...command, inputExample: { id: 9 } }] })).toThrow('records.open');
});

it('keeps the same failed batch evidence and typed image in MCP and API-key calls', async () => {
  const image = { type: 'image', mimeType: 'image/png', data: 'pixels' };
  const results = [{ ok: true, result: 'opened' }, { ok: false, error: 'missing' }];
  const surface = mcp.createCommandSurface({ ...host(), dispatch: () => ({ batch: true, results, content: [image] }) });
  const request = { name: 'execute_delegated_tool', input: { toolId: command.id, input: command.inputExample } };
  const expected = { isError: true, content: [image, { type: 'text', text: JSON.stringify({ batch: true, results,
    status: 'partial_failure', outcome: 'partial_failure', isError: true }) }] };
  expect(await surface.call(request)).toEqual(expected);
  expect(await surface.executeTool(request)).toEqual(expected);
});
