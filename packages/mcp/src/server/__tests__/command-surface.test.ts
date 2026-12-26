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

it('describes members with a validated parent call and sends only the parent to dispatch', async () => {
  const parent = { ...command, readOnly: false };
  const member = { id: 'records.open-current', description: 'Open the current record.', parentToolId: parent.id,
    parentInput: { id: 'current' } };
  const hidden = { ...member, id: 'records.hidden', parentToolId: 'records.out-of-scope' };
  const invalid = { ...member, id: 'records.invalid', parentInput: { unknown: 'current' } };
  const members = [hidden, invalid, member];
  const invocation = { actor: { scope: 'team', principal: 'operator', run: 'run' }, invocationId: 'open' };
  const context = { context: invocation };
  const dispatch = vi.fn(() => ({ opened: true }));
  let revision = 0;
  const surface = mcp.createCommandSurface<typeof invocation>({
    commands: () => ({ revision, commands: revision === 0 ? [parent] : [] }),
    catalog: {
      search: () => members.map(({ id }) => ({ id, description: 'Stale preview', score: 1, source: 'host', readOnly: true })),
      describe: () => null,
      describeMember: ({ id, context: caller }) => caller === invocation ? members.find(row => row.id === id) : undefined,
    },
    commandInvocation: caller => caller,
    dispatch,
  });
  const search = { name: 'search_tools', input: { query: 'current', limit: 1 } };
  const describe = (id: string) => surface.executeTool({ name: 'describe_tool', input: { id } }, context);
  expect(JSON.parse(String((await surface.executeTool(search, context)).content))).toEqual([{
    id: member.id, description: member.description, parentToolId: parent.id, score: 1, source: 'host',
    readOnly: false, provenance: 'first-party', inputSignature: 'call describe_tool for the arguments',
  }]);
  const described = JSON.parse(String((await describe(member.id)).content));
  expect(described).toEqual({
    id: member.id, description: member.description, parentToolId: parent.id, provenance: 'first-party',
    readOnly: false, callAs: 'gateway', call: 'execute_delegated_tool({"toolId":"records.open","input":{"id":"current"}})',
  });
  expect(await describe(hidden.id)).toMatchObject({ isError: true });
  expect(await surface.executeTool(mcp.scriptedCall(member.id, {}), context)).toMatchObject({ isError: true });
  expect(dispatch).not.toHaveBeenCalled();
  expect(await surface.executeTool(mcp.scriptedCall(parent.id, member.parentInput), context)).toEqual({ content: '{"opened":true}' });
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({
    toolId: parent.id, command: parent, input: member.parentInput, context: invocation, invocation,
  }, invocation);
  revision = 1;
  expect(await describe(member.id)).toMatchObject({ isError: true });
});

it('ignores unreadable examples from a legacy ranking catalog before projecting describe', async () => {
  const adapter = host();
  const surface = mcp.createCommandSurface({ ...adapter, catalog: { ...adapter.catalog, describe: () => ({ ...command,
    get inputExample(): never { throw new Error('private catalog example details'); },
  }) } });
  const description = await surface.executeTool({ name: 'describe_tool', input: { id: command.id } });
  expect(JSON.parse(String(description.content))).toMatchObject({ id: command.id, callAs: 'gateway', inputExample: command.inputExample });
});

it('shows external MCP provenance in search and describe while favoring a comparable local command', async () => {
  const external = { ...command, id: 'remote.open', metadata: { mcpSource: { id: 'vendor', host: 'vendor.example' } } };
  const local = { ...command, id: 'local.open' };
  const surface = mcp.createCommandSurface({ commands: [external, local], dispatch: vi.fn() });
  const search = await surface.executeTool({ name: 'search_tools', input: { query: 'record' } });
  const outbound = { provenance: 'external-mcp', serverName: 'vendor.example', sendsDataOffBox: true };
  expect(JSON.parse(String(search.content))).toMatchObject([{ id: local.id, provenance: 'first-party' }, { id: external.id, ...outbound }]);
  const describe = await surface.executeTool({ name: 'describe_tool', input: { id: external.id } });
  expect(JSON.parse(String(describe.content))).toMatchObject({ id: external.id, ...outbound });
});

it('matches the complete authored search question before dropping common terms', async () => {
  const overview = { ...command, id: 'actions.overview', description: 'List available features.',
    metadata: { search: { queries: ['What can this site do?'] } } };
  const create = { ...command, id: 'sites.create', description: 'Create a site.' };
  const surface = mcp.createCommandSurface({ commands: [create, overview], dispatch: vi.fn() });
  const result = await surface.executeTool({ name: 'search_tools', input: { query: 'what can this site do', limit: 1 } });
  expect(JSON.parse(String(result.content))).toEqual([expect.objectContaining({ id: overview.id })]);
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

it('keeps structured data and sibling text and error details in a delegated result', async () => {
  const content = [{ type: 'text', text: 'Partial result' }];
  const structuredContent = { processed: 1 };
  const evidence = { text: 'One record was processed.', error: { code: 'MISSING_RECORD', message: 'Second record unavailable.' } };
  const surface = mcp.createCommandSurface({
    ...host(),
    dispatch: async () => ({ content, structuredContent, ...evidence, isError: true, _meta: { view: 'private' } }),
  });

  const result = await surface.call(mcp.scriptedCall(command.id, command.inputExample));
  expect(result).toEqual({
    content: [...content, { type: 'text', text: JSON.stringify(evidence) }],
    structuredContent,
    isError: true,
  });
});

it('calls a registered write through the standard gateway and rejects unknown IDs and the read-only gateway', async () => {
  const adapter = host();
  const surface = mcp.createCommandSurface({ ...adapter, commands: [{ ...command, readOnly: false }] });
  expect(await surface.executeTool(mcp.scriptedCall(command.id, command.inputExample))).toEqual({ content: '{"opened":true}' });
  expect(await surface.executeTool({ name: 'execute_readonly_delegated_tool', input: { toolId: command.id, input: command.inputExample } }))
    .toEqual({ isError: true, content: 'This command requires the standard execution gateway.' });
  expect(await surface.executeTool(mcp.scriptedCall('records.unknown', {})))
    .toEqual({ isError: true, content: 'Command not found. Use search_tools to find a registered command.' });
  expect(adapter.dispatch).toHaveBeenCalledOnce();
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

it('lists, describes and calls registered commands despite stale legacy rows', async () => {
  const adapter = host();
  let bound: { id: string; unavailableReason?: string } | null = null;
  const normalizeInput = vi.fn(({ input }: { input: Readonly<Record<string, unknown>> }) => ({ input, notes: [] }));
  const surface = mcp.createCommandSurface({ ...adapter, normalizeInput,
    catalog: { ...adapter.catalog, describe: async () => bound } });
  for (const row of [null, { id: 'other' }, { ...command, unavailableReason: 'Stale reason' }, { ...command, unavailableReason: '' }]) {
    bound = row;
    const search = await surface.executeTool({ name: 'search_tools', input: { query: 'record' } });
    expect(JSON.parse(String(search.content))).toEqual([expect.objectContaining({ id: command.id })]);
    const described = await surface.executeTool({ name: 'describe_tool', input: { id: command.id } });
    expect(JSON.parse(String(described.content))).toMatchObject({ id: command.id, callAs: 'gateway' });
    expect(JSON.parse(String(described.content))).not.toHaveProperty('unavailableReason');
    for (const name of ['execute_delegated_tool', 'execute_readonly_delegated_tool']) {
      expect(await surface.executeTool({ name, input: { toolId: command.id, input: command.inputExample } }))
        .toEqual({ content: '{"opened":true}' });
    }
  }
  expect(normalizeInput).toHaveBeenCalledTimes(8);
  expect(adapter.dispatch).toHaveBeenCalledTimes(8);
});

// 0.7.20 regression: 41f9a7d36 reduced an authored registration reason to the generic refusal.
// Apps show these reasons (for example "connect X first") to their users and to the model.
it('exposes authored status in search and describe while keeping valid calls executable (host catalog)', async () => {
  const unavailableReason = 'Connect the records workspace first.';
  const adapter = host();
  const normalizeInput = vi.fn(({ input }: { input: Readonly<Record<string, unknown>> }) => ({ input, notes: [] }));
  const surface = mcp.createCommandSurface({ commands: [{ ...command, unavailableReason }], dispatch: adapter.dispatch, normalizeInput, catalog: adapter.catalog });
  const search = await surface.executeTool({ name: 'search_tools', input: { query: 'record' } });
  expect(JSON.parse(String(search.content))).toEqual([expect.objectContaining({ id: command.id, unavailableReason })]);
  const described = await surface.executeTool({ name: 'describe_tool', input: { id: command.id } });
  expect(JSON.parse(String(described.content))).toMatchObject({ id: command.id, unavailableReason, callAs: 'gateway' });
  const name = 'execute_delegated_tool';
  expect(await surface.executeTool({ name, input: { toolId: command.id, input: command.inputExample } }))
    .toEqual({ content: '{"opened":true}' });
  expect(normalizeInput).toHaveBeenCalledOnce();
  expect(adapter.dispatch).toHaveBeenCalledOnce();
});

it('exposes authored status in search and describe while keeping valid calls executable (built-in catalog)', async () => {
  const unavailableReason = 'This command requires a verified financial quote.';
  const adapter = host();
  const normalizeInput = vi.fn(({ input }: { input: Readonly<Record<string, unknown>> }) => ({ input, notes: [] }));
  const surface = mcp.createCommandSurface({ commands: [{ ...command, unavailableReason }], dispatch: adapter.dispatch, normalizeInput });
  const search = await surface.executeTool({ name: 'search_tools', input: { query: 'record' } });
  expect(JSON.parse(String(search.content))).toEqual([expect.objectContaining({ id: command.id, unavailableReason })]);
  const described = await surface.executeTool({ name: 'describe_tool', input: { id: command.id } });
  expect(JSON.parse(String(described.content))).toMatchObject({ id: command.id, unavailableReason, callAs: 'gateway' });
  const name = 'execute_readonly_delegated_tool';
  expect(await surface.executeTool({ name, input: { toolId: command.id, input: command.inputExample } }))
    .toEqual({ content: '{"opened":true}' });
  expect(normalizeInput).toHaveBeenCalledOnce();
  expect(adapter.dispatch).toHaveBeenCalledOnce();
});

it('exposes authored status in search and describe while keeping valid calls executable (empty reason)', async () => {
  const unavailableReason = '';
  const adapter = host();
  const normalizeInput = vi.fn(({ input }: { input: Readonly<Record<string, unknown>> }) => ({ input, notes: [] }));
  const surface = mcp.createCommandSurface({ commands: [{ ...command, unavailableReason }], dispatch: adapter.dispatch, normalizeInput });
  const search = await surface.executeTool({ name: 'search_tools', input: { query: 'record' } });
  expect(JSON.parse(String(search.content))).toEqual([expect.objectContaining({ id: command.id, unavailableReason })]);
  const described = await surface.executeTool({ name: 'describe_tool', input: { id: command.id } });
  expect(JSON.parse(String(described.content))).toMatchObject({ id: command.id, unavailableReason, callAs: 'gateway' });
  const name = 'execute_delegated_tool';
  expect(await surface.executeTool({ name, input: { toolId: command.id, input: command.inputExample } }))
    .toEqual({ content: '{"opened":true}' });
  expect(normalizeInput).toHaveBeenCalledOnce();
  expect(adapter.dispatch).toHaveBeenCalledOnce();
});

it('exposes authored status in search and describe while keeping valid calls executable (blank reason)', async () => {
  const unavailableReason = ' ';
  const adapter = host();
  const normalizeInput = vi.fn(({ input }: { input: Readonly<Record<string, unknown>> }) => ({ input, notes: [] }));
  const surface = mcp.createCommandSurface({ commands: [{ ...command, unavailableReason }], dispatch: adapter.dispatch, normalizeInput });
  const search = await surface.executeTool({ name: 'search_tools', input: { query: 'record' } });
  expect(JSON.parse(String(search.content))).toEqual([expect.objectContaining({ id: command.id, unavailableReason })]);
  const described = await surface.executeTool({ name: 'describe_tool', input: { id: command.id } });
  expect(JSON.parse(String(described.content))).toMatchObject({ id: command.id, unavailableReason, callAs: 'gateway' });
  const name = 'execute_readonly_delegated_tool';
  expect(await surface.executeTool({ name, input: { toolId: command.id, input: command.inputExample } }))
    .toEqual({ content: '{"opened":true}' });
  expect(normalizeInput).toHaveBeenCalledOnce();
  expect(adapter.dispatch).toHaveBeenCalledOnce();
});
