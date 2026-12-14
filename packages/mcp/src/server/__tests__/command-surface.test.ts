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

it('ignores unreadable examples from a legacy ranking catalog before projecting describe', async () => {
  const adapter = host();
  const surface = mcp.createCommandSurface({ ...adapter, catalog: { ...adapter.catalog, describe: () => ({ ...command,
    get inputExample(): never { throw new Error('private catalog example details'); },
  }) } });
  const description = await surface.executeTool({ name: 'describe_tool', input: { id: command.id } });
  expect(JSON.parse(String(description.content))).toMatchObject({ id: command.id, callAs: 'gateway', inputExample: command.inputExample });
});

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

it('exposes a registered no-argument command without granting execution to catalog-only guidance', async () => {
  const adapter = host();
  const status = { id: 'records.status', readOnly: true };
  const guidance = { id: 'records.guide' };
  const surface = mcp.createCommandSurface({ ...adapter, commands: [status], catalog: {
    ...adapter.catalog, describe: ({ id }) => [status, guidance].find(entry => entry.id === id),
  } });
  const invoke = (toolId: string, input: Record<string, unknown>) => surface.call({
    name: 'execute_readonly_delegated_tool', input: { toolId, input },
  });
  expect(await invoke(status.id, { unexpected: true })).toMatchObject({ isError: true, structuredContent: {
    command: { inputExample: {} }, issues: [{ path: '/unexpected', kind: 'unknown' }],
  } });
  expect(await invoke(guidance.id, {})).toMatchObject({ isError: true });
  expect(adapter.dispatch).not.toHaveBeenCalled();
  expect(await invoke(status.id, {})).not.toHaveProperty('isError');
  expect(adapter.dispatch).toHaveBeenCalledOnce();
});

it('logs one ignored-example diagnostic and keeps commands with missing or invalid examples callable', async () => {
  const adapter = host();
  const missing = { id: 'records.missing', description: command.description, inputSchema: command.inputSchema, readOnly: true };
  const invalid = { ...command, id: 'records.invalid', inputExample: { id: 9 } };
  const commands = [missing, invalid, command];
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const surface = mcp.createCommandSurface({ ...adapter, commands, catalog: { ...adapter.catalog,
      describe: ({ id }) => id === missing.id ? { ...missing, inputExample: { id: 'unchecked-catalog-value' } } : commands.find(entry => entry.id === id),
    } });
    const description = await surface.executeTool({ name: 'describe_tool', input: { id: invalid.id } });
    const declaration = JSON.parse(String(description.content));
    expect(declaration).toMatchObject({ id: invalid.id, callAs: 'gateway', inputSchema: command.inputSchema });
    expect(declaration).not.toHaveProperty('inputExample');
    expect(declaration).not.toHaveProperty('unavailableReason');
    expect((await surface.call(mcp.scriptedCall(invalid.id, { id: 9 }))).structuredContent)
      .toMatchObject({ stage: 'invalid_command_arguments', command: { inputSchema: command.inputSchema } });
    expect(surface.listUnavailableTools()).toEqual([]);
    expect(adapter.dispatch).not.toHaveBeenCalled();
    const described = await surface.executeTool({ name: 'describe_tool', input: { id: missing.id } });
    expect(JSON.parse(String(described.content))).toMatchObject({ id: missing.id, callAs: 'gateway', inputSchema: missing.inputSchema, inputSignature: 'id: string' });
    expect(JSON.parse(String(described.content))).not.toHaveProperty('inputExample');
    expect(warn).toHaveBeenCalledExactlyOnceWith(`mcp ${invalid.id}: input example ignored — does not match field "/id" Source: registry.`);
    expect(await surface.executeTool(mcp.scriptedCall(missing.id, { id: 'existing' }))).toEqual({ content: '{"opened":true}' });
    expect(await surface.executeTool({ name: 'execute_delegated_tool', input: { toolId: command.id, input: command.inputExample } })).toEqual({ content: '{"opened":true}' });
    expect(await surface.executeTool(mcp.scriptedCall(invalid.id, { id: 'existing' }))).toEqual({ content: '{"opened":true}' });
    expect(adapter.dispatch).toHaveBeenCalledTimes(3);
  } finally { warn.mockRestore(); }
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

it('hides stale legacy hits after revocation and rejects both gateways before normalization', async () => {
  const adapter = host();
  let bound: { id: string; unavailableReason?: string } | null = command;
  const normalizeInput = vi.fn(({ input }: { input: Readonly<Record<string, unknown>> }) => ({ input, notes: [] }));
  const surface = mcp.createCommandSurface({ ...adapter, normalizeInput,
    catalog: { ...adapter.catalog, describe: async () => bound } });
  const invoke = (name: string) => surface.executeTool({ name, input: { toolId: command.id, input: command.inputExample } });
  const search = () => surface.call({ name: 'search_tools', input: { query: 'record' } });
  expect(JSON.stringify(await search())).toContain(command.id);
  const refusal = { isError: true, content: 'This command is unavailable for this caller.' };
  for (const row of [null, { id: 'other' }, { ...command, unavailableReason: 'Private workspace policy' }, { ...command, unavailableReason: '' }]) {
    bound = row;
    const hidden = await search();
    expect(hidden.content[0]).toEqual({ type: 'text', text: '[]' });
    expect(hidden.structuredContent).toMatchObject({ matched: false, nearest: [] });
    expect(await surface.executeTool({ name: 'describe_tool', input: { id: command.id } })).toEqual(refusal);
    expect(await invoke('execute_delegated_tool')).toEqual(refusal);
    expect(await invoke('execute_readonly_delegated_tool')).toEqual(refusal);
  }
  expect(normalizeInput).not.toHaveBeenCalled();
  expect(adapter.dispatch).not.toHaveBeenCalled();
  bound = command;
  expect(await invoke('execute_readonly_delegated_tool')).toEqual({ content: '{"opened":true}' });
  expect(adapter.dispatch).toHaveBeenCalledOnce();
});

it('keeps an explicit registration refusal in host diagnostics only', async () => {
  const adapter = host();
  const unavailableReason = 'Disabled for a private workflow';
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const surface = mcp.createCommandSurface({ ...adapter, commands: [{ ...command, unavailableReason }] });
    expect(surface.listUnavailableTools()).toMatchObject([{ id: command.id, reason: unavailableReason }]);
    const unavailable = await surface.executeTool({ name: 'describe_tool', input: { id: command.id } });
    expect(unavailable).toEqual({ isError: true, content: 'This command is unavailable for this caller.' });
    for (const name of ['execute_delegated_tool', 'execute_readonly_delegated_tool']) {
      expect(await surface.executeTool({ name, input: { toolId: command.id, input: command.inputExample } })).toEqual(unavailable);
    }
    expect(adapter.dispatch).not.toHaveBeenCalled();
  } finally { warn.mockRestore(); }
});
