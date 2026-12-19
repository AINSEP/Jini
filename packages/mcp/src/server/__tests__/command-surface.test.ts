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
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: 'This command is unavailable for this caller. Use search_tools to find a command you can access.' }] });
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
  const refusal = { isError: true, content: 'This command is unavailable for this caller. Use search_tools to find a command you can access.' };
  const unavailableReason = 'Connect the records workspace first.';
  // 0.7.20 regression: a catalog row's own non-blank reason reached callers only as the generic text.
  // It still never runs. A revoked or blank row stays indistinguishable from an absent command.
  const reasoned = { isError: true, content: unavailableReason };
  const describedReason = { content: JSON.stringify({ id: command.id, callAs: 'none', unavailableReason }) };
  for (const [row, described, executed] of [[null, refusal, refusal], [{ id: 'other' }, refusal, refusal],
    [{ ...command, unavailableReason }, describedReason, reasoned], [{ ...command, unavailableReason: '' }, refusal, refusal]] as const) {
    bound = row;
    const hidden = await search();
    expect(hidden.content[0]).toEqual({ type: 'text', text: '[]' });
    expect(hidden.structuredContent).toMatchObject({ matched: false, nearest: [] });
    expect(await surface.executeTool({ name: 'describe_tool', input: { id: command.id } })).toEqual(described);
    expect(await invoke('execute_delegated_tool')).toEqual(executed);
    expect(await invoke('execute_readonly_delegated_tool')).toEqual(executed);
  }
  expect(normalizeInput).not.toHaveBeenCalled();
  expect(adapter.dispatch).not.toHaveBeenCalled();
  bound = command;
  expect(await invoke('execute_readonly_delegated_tool')).toEqual({ content: '{"opened":true}' });
  expect(adapter.dispatch).toHaveBeenCalledOnce();
});

// 0.7.20 regression: 41f9a7d36 reduced an authored registration reason to the generic refusal.
// Apps show these reasons (for example "connect X first") to their users and to the model.
it('tells an admitted caller why a registered command is unavailable, and never dispatches it', async () => {
  const adapter = host();
  const unavailableReason = 'Connect the records workspace first.';
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const surface = mcp.createCommandSurface({ ...adapter, commands: [{ ...command, unavailableReason }] });
    expect(surface.listUnavailableTools()).toMatchObject([{ id: command.id, reason: unavailableReason }]);
    const described = await surface.executeTool({ name: 'describe_tool', input: { id: command.id } });
    expect(described).toEqual({ content: JSON.stringify({ id: command.id, callAs: 'none', unavailableReason }) });
    for (const name of ['execute_delegated_tool', 'execute_readonly_delegated_tool']) {
      expect(await surface.executeTool({ name, input: { toolId: command.id, input: command.inputExample } }))
        .toEqual({ isError: true, content: unavailableReason });
    }
    const searched = await surface.call({ name: 'search_tools', input: { query: 'record' } });
    expect(searched.content[0]).toEqual({ type: 'text', text: '[]' });
    expect(adapter.dispatch).not.toHaveBeenCalled();
  } finally { warn.mockRestore(); }
});

it('refuses an unavailable command with its exact reason on a host without a catalog, before normalization', async () => {
  const unavailableReason = 'This command requires a verified financial quote.';
  const dispatch = vi.fn();
  const normalizeInput = vi.fn(({ input }: { input: Readonly<Record<string, unknown>> }) => ({ input, notes: [] }));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const surface = mcp.createCommandSurface({ commands: [{ ...command, unavailableReason }], admit: () => true, dispatch, normalizeInput });
    for (const name of ['execute_delegated_tool', 'execute_readonly_delegated_tool']) {
      // MCP callers get the authored text as the only text block, so a host can match it and attach its own code.
      expect(await surface.call({ name, input: { toolId: command.id, input: command.inputExample } }))
        .toEqual({ isError: true, content: [{ type: 'text', text: unavailableReason }] });
    }
    expect(normalizeInput).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  } finally { warn.mockRestore(); }
});

it('keeps an unavailable command absent for a caller that is not admitted to it', async () => {
  const unavailableReason = 'Connect the records workspace first.';
  const dispatch = vi.fn();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const admitted = mcp.createCommandSurface({ commands: [{ ...command, unavailableReason }], admit: () => true, dispatch });
    const denied = mcp.createCommandSurface({ commands: [{ ...command, unavailableReason }], admit: () => false, dispatch });
    const missing = mcp.createCommandSurface({ commands: [{ ...command, id: 'records.other' }], admit: () => true, dispatch });
    const requests = [{ name: 'describe_tool', input: { id: command.id } },
      ...['execute_delegated_tool', 'execute_readonly_delegated_tool'].map(name => ({ name, input: { toolId: command.id, input: command.inputExample } }))];
    for (const request of requests) {
      const absent = await missing.executeTool(request);
      expect(absent).toEqual({ isError: true, content: 'This command is unavailable for this caller. Use search_tools to find a command you can access.' });
      expect(await denied.executeTool(request)).toEqual(absent);
      expect(JSON.stringify(await denied.call(request))).not.toContain(unavailableReason);
      expect(JSON.stringify(await admitted.call(request))).toContain(unavailableReason);
    }
    expect(dispatch).not.toHaveBeenCalled();
  } finally { warn.mockRestore(); }
});

it('does not reveal an unavailable write command through the read-only gateway, or a blank reason anywhere', async () => {
  const dispatch = vi.fn();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const write = mcp.createCommandSurface({ commands: [{ ...command, readOnly: false, unavailableReason: 'Connect the records workspace first.' }], dispatch });
    const call = (name: string) => ({ name, input: { toolId: command.id, input: command.inputExample } });
    const refusal = { isError: true, content: 'This command is unavailable for this caller. Use search_tools to find a command you can access.' };
    expect(await write.executeTool(call('execute_readonly_delegated_tool'))).toEqual(refusal);
    expect(await write.executeTool(call('execute_delegated_tool'))).toEqual({ isError: true, content: 'Connect the records workspace first.' });
    const blank = mcp.createCommandSurface({ commands: [{ ...command, unavailableReason: ' ' }], dispatch });
    for (const request of [{ name: 'describe_tool', input: { id: command.id } }, call('execute_delegated_tool'), call('execute_readonly_delegated_tool')]) {
      expect(await blank.executeTool(request)).toEqual(refusal);
    }
    expect(dispatch).not.toHaveBeenCalled();
  } finally { warn.mockRestore(); }
});
