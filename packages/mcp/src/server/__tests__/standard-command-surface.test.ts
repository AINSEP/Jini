import { expect, it, vi } from 'vitest';
import * as mcp from '../../index.js';
import { commandSnapshots } from '../command-surface-snapshot.js';
import { buildToolIndex, handleToolCall } from '../tool-protocol.js';
import { createToolServerCapture } from './tool-server-capture.fixture.js';

type Context = { readonly principal: 'member' | 'owner' };
const member = { context: { principal: 'member' } } as const;
const owner = { context: { principal: 'owner' } } as const;

const open = {
  id: 'stories.open', description: 'Read a story by its title', keywords: ['bibliography'], readOnly: true,
  input: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
  routing: { namespace: 'stories', audit: true },
} as const;
const secret = {
  id: 'stories.secrets', description: 'Read an embargoed story', keywords: ['bibliography', 'secret'], readOnly: true,
  input: { type: 'object', properties: { secretId: { type: 'string' } }, required: ['secretId'], additionalProperties: false },
  example: { secretId: 'authored-example' },
} as const;
const write = { id: 'stories.write', description: 'Write a story', input: open.input } as const;

function textOf(result: { content: unknown }): string {
  const blocks = result.content as Array<{ text: string }>;
  return blocks[0]!.text;
}

it('indexes only authored notes at their own weight and keeps search previews compact', async () => {
  const command = { ...open, usageNotes: 'Use the stackroom for archived stories.' };
  const surface = mcp.createCommandSurface({ commands: [command], dispatch: vi.fn() });
  const result = await surface.call({ name: mcp.META_TOOLS.search, input: { query: 'stackroom' } });
  expect(JSON.parse(textOf(result))).toEqual([{
    // BM25F for one notes-only match in a one-row catalog: idf ln(4/3), notes weight 0.5, k1 1.2.
    id: open.id, description: open.description, score: expect.closeTo(Math.log(4 / 3) * 0.5 * 2.2 / 1.7, 12),
    source: 'command', inputSignature: 'title: string', readOnly: true,
  }]);
  const described = await surface.call({ name: mcp.META_TOOLS.describe, input: { id: open.id } });
  expect(JSON.parse(textOf(described)).usageNotes).toContain(command.usageNotes);
  expect(textOf(described)).not.toContain('bibliography');
  const generated = await surface.call({ name: mcp.META_TOOLS.search, input: { query: 'placeholders' } });
  expect(JSON.parse(textOf(generated))).toEqual([]);
});

it('ranks the built-in command index with the host-supplied search engine', async () => {
  const engine = {
    name: 'constant',
    build: ({ documents }: { documents: readonly { id: number }[] }) => ({
      size: documents.length,
      search: () => documents.map(({ id }) => ({ id, score: 7, matchedTerms: ['story'] })),
    }),
  };
  const surface = mcp.createCommandSurface({ commands: [open, write], searchEngine: engine, dispatch: vi.fn() });
  const hits = JSON.parse(textOf(await surface.call({ name: mcp.META_TOOLS.search, input: { query: 'story' } })));
  expect(hits.map((hit: { id: string; score: number }) => [hit.id, hit.score])).toEqual([[open.id, 7], [write.id, 7]]);
});

it('returns purpose-only matches while describe keeps the registered long description', async () => {
  const command = { ...open, purpose: 'Retrieve the anthology.' };
  const surface = mcp.createCommandSurface({ commands: [command, write], dispatch: vi.fn() });
  const result = await surface.call({ name: mcp.META_TOOLS.search, input: { query: 'anthology' } });
  expect(JSON.parse(textOf(result))).toMatchObject([{ id: command.id, description: command.purpose }]);
  const described = await surface.call({ name: mcp.META_TOOLS.describe, input: { id: command.id } });
  expect(JSON.parse(textOf(described)).description).toBe(command.description);
});

it('skips empty and tokenless default queries without intercepting host catalog searches', async () => {
  const { index } = commandSnapshots({ source: [open], schema: input => input, report: vi.fn(), reservedId: 'read_tool_result' })();
  expect(index.search({ query: '' })).toEqual([]);
  expect(index.search({ query: ' \t' })).toEqual([]);
  const query = '...';
  const commands = [{ ...open, description: 'Read a story...' }];
  const surface = mcp.createCommandSurface({ commands, dispatch: vi.fn() });
  const request = { name: mcp.META_TOOLS.search, input: { query } };
  const missed = await surface.call(request);
  expect(JSON.parse(textOf(missed))).toEqual([]);
  expect(missed.structuredContent).toMatchObject({ matched: false, nearest: [] });
  const search = vi.fn(() => [{ id: open.id, description: 'Host result', source: 'host', score: 1 }]);
  const override = mcp.createCommandSurface({ commands, catalog: { search, describe: () => null }, dispatch: vi.fn() });
  expect(JSON.parse(textOf(await override.call(request)))[0].id).toBe(open.id);
  expect(search).toHaveBeenCalledExactlyOnceWith({ query }, { limit: 5 });
});

it.each(['static', 'live'])('rejects read_tool_result in the initial %s snapshot even without a paging scope', source => {
  const commands = [{ ...open, id: 'read_tool_result' }];
  const host = { commands: source === 'static' ? commands : () => ({ revision: 1, commands }), dispatch: vi.fn() };
  const error = expect.objectContaining({ commandId: 'read_tool_result', message: 'Command read_tool_result is reserved for tool result paging.' });
  expect(() => mcp.createCommandSurface({ ...host, resultScope: () => 'caller' })).toThrow(error);
  expect(() => mcp.createCommandSurface(host)).toThrow(error);
});

it('scopes keyword search, describe, and execute without ever treating model arguments as caller context', async () => {
  const admit = vi.fn(({ toolId, context }: { toolId: string; context: Context }) => toolId !== secret.id || context.principal === 'owner');
  const dispatch = vi.fn((call: { command: unknown; context: Context; input: unknown }) => ({ opened: call.input }));
  const surface = mcp.createCommandSurface<Context>({ commands: [open, secret, write], admit, dispatch });
  expect(Object.values(mcp.META_TOOLS)).toEqual(surface.providerTools.map(tool => tool.id));
  const search = await surface.call({ name: mcp.META_TOOLS.search, input: { query: 'bibliography', limit: 1 } }, member);
  expect(JSON.parse(textOf(search))).toEqual([expect.objectContaining({ id: open.id, inputSignature: 'title: string' })]);
  expect(textOf(search)).not.toMatch(/bibliography|secretId|routing/);
  expect(JSON.parse(textOf(await surface.call({ name: mcp.META_TOOLS.search, input: { query: 'secret' } }, owner)))[0].id).toBe(secret.id);
  const describe = (id: string, options: typeof member | typeof owner) => surface.call({ name: mcp.META_TOOLS.describe, input: { id } }, options);
  const hidden = await describe(secret.id, member);
  expect(hidden).toEqual(await describe('not-a-command', member));
  expect(textOf(hidden)).not.toContain('secretId');
  expect(JSON.parse(textOf(await describe(secret.id, owner))).inputExample).toEqual(secret.example);
  expect(await surface.call({ ...mcp.scriptedCall(secret.id, secret.example), input: {
    ...mcp.scriptedCall(secret.id, secret.example).input, context: owner.context,
  } }, member)).toMatchObject({ isError: true });
  expect(await surface.call(mcp.scriptedCall(secret.id, secret.example), member)).toMatchObject({ isError: true });
  expect(dispatch).not.toHaveBeenCalled();
  expect(await surface.call(mcp.scriptedCall(open.id, { title: 'A title' }), member)).not.toHaveProperty('isError');
  expect(dispatch.mock.calls[0]?.[0]).toMatchObject({ command: open, context: member.context, input: { title: 'A title' } });
  expect(dispatch.mock.calls[0]?.[0].command).toBe(open);
  expect(admit.mock.calls.some(([call]) => call.context === member.context)).toBe(true);
});

it('builds the live catalog once per revision and observes bad envelopes, recovery, refusals, and ordinary returned data', async () => {
  let commands = [open] as readonly (typeof open | typeof write)[];
  let revision = 1;
  const list = vi.fn(() => commands);
  const observe = vi.fn();
  const dispatch = vi.fn(({ input }: { input: Record<string, unknown> }) => {
    if (input.title === 'Refuse') throw new mcp.CommandRefusal({ code: 'USER_APPROVAL', message: 'Ask the project owner.', userAction: 'Open approvals.' });
    return { ok: false, code: 'ORDINARY_DATA', message: 'This is a record.' };
  });
  const surface = mcp.createCommandSurface<Context>({ commands: { revision: () => revision, list }, observe, dispatch });
  surface.toolsFor(member);
  surface.stdioFor(member);
  const result = await surface.call(mcp.scriptedCall(open.id, { title: 123, extra: true }), member);
  expect(result).toMatchObject({ isError: true, structuredContent: { command: { inputSchema: open.input, inputExample: { title: expect.any(String) }, usageNotes: expect.stringMatching(/example/iu) },
    issues: expect.arrayContaining([expect.objectContaining({ path: '/title', kind: 'wrong_type' }), expect.objectContaining({ path: '/extra', kind: 'unknown' })]) } });
  expect(dispatch).not.toHaveBeenCalled();
  const data = await surface.call(mcp.scriptedCall(open.id, { title: 'Plain data' }), member);
  expect(data).not.toHaveProperty('isError');
  expect(JSON.parse(textOf(data))).toMatchObject({ ok: false, code: 'ORDINARY_DATA' });
  const refused = mcp.scriptedCall(open.id, { title: 'Refuse' });
  expect(await surface.call(refused, member)).toMatchObject({ isError: true, structuredContent: { code: 'USER_APPROVAL', message: 'Ask the project owner.', userAction: 'Open approvals.' } });
  expect(await surface.executeTool(refused, member)).toMatchObject({ isError: true, content: expect.stringContaining('Ask the project owner.') });
  expect(await surface.call({ name: mcp.META_TOOLS.execute, input: {} }, member)).toMatchObject({ isError: true });
  expect(list).toHaveBeenCalledTimes(1);
  revision++;
  commands = [write];
  expect(await surface.call(mcp.scriptedCall(open.id, { title: 'Stale' }), member)).toMatchObject({ isError: true });
  expect(await surface.call({ name: mcp.META_TOOLS.executeReadonly, input: { toolId: write.id, input: { title: 'Do not write' } } }, member)).toMatchObject({ isError: true });
  expect(list).toHaveBeenCalledTimes(2);
  expect(dispatch).toHaveBeenCalledTimes(3);
  expect(observe.mock.calls.map(([event]) => event.ok)).toEqual([false, true, false, false, false, false, false]);
  expect(observe.mock.calls[0]?.[0]).toEqual({ call: { ...mcp.scriptedCall(open.id, { title: 123, extra: true }), context: member.context }, result, ok: false, durationMs: expect.any(Number) });
});

it('keeps injected rankings behind the same admission boundary and pins the admitted schema and signature', async () => {
  const catalog = {
    search: () => [{ id: secret.id, description: 'Keyword dump', score: 9, source: 'fts' }, { id: open.id, description: 'Wrong title', score: 8, source: 'fts' }],
    describe: ({ id }: { id: string }) => ({ id, inputSchema: { type: 'object' }, sideEffects: 'unknown' as const }),
  };
  const surface = mcp.createCommandSurface<Context>({ commands: [open, secret], catalog, admit: ({ toolId }) => toolId !== secret.id, dispatch: vi.fn() });
  const result = await surface.call({ name: 'search_tools', input: { query: 'anything', limit: 1 } }, member);
  expect(JSON.parse(textOf(result))).toEqual([expect.objectContaining({ id: open.id, inputSignature: 'title: string' })]);
  expect(textOf(result)).not.toMatch(/Wrong title|secret|Keyword dump/);
});

it('keeps legacy descriptor and catalog internals out of public descriptions', async () => {
  const descriptor = { id: open.id, description: open.description, inputSchema: open.input, inputExample: { title: 'News' },
    metadata: { search: { keywords: 'host-vocabulary' } }, routing: 'private-handler-key',
  };
  const catalog = { search: () => [], describe: () => ({ ...descriptor, connection: 'private-catalog-key' }) };
  const surface = mcp.createCommandSurface({ commands: [descriptor], catalog, dispatch: vi.fn() });
  const result = await surface.call({ name: mcp.META_TOOLS.describe, input: { id: descriptor.id } });
  expect(JSON.parse(textOf(result))).toMatchObject({ id: descriptor.id, inputSchema: open.input });
  expect(textOf(result)).not.toMatch(/host-vocabulary|private-handler-key|private-catalog-key/);
});

it('searches and calls local commands that lack an authored ID, URL, or money example', async () => {
  const fields = ['articleId', 'websiteUrl', 'priceCents'] as const;
  const commands = fields.map(field => ({ id: `needs.${field}`, description: 'Find a published reference', input: {
    type: 'object', properties: { [field]: { type: 'string' } }, required: [field], additionalProperties: false,
  } }));
  const dispatch = vi.fn(() => ({ opened: true }));
  const surface = mcp.createCommandSurface<Context>({ commands: [...commands, open], dispatch });
  const search = await surface.call({ name: mcp.META_TOOLS.search, input: { query: 'Find a published reference', limit: fields.length } }, member);
  expect(JSON.parse(textOf(search)).map(({ id }: { id: string }) => id).sort()).toEqual(commands.map(({ id }) => id).sort());
  for (const [position, command] of commands.entries()) {
    const describe = await surface.call({ name: mcp.META_TOOLS.describe, input: { id: command.id } }, member);
    const declaration = JSON.parse(textOf(describe));
    expect(declaration).toMatchObject({ callAs: 'gateway', inputSchema: command.input, inputSignature: `${fields[position]}: string` });
    expect(declaration).not.toHaveProperty('inputExample');
    expect(await surface.call(mcp.scriptedCall(command.id, {}), member)).toMatchObject({ isError: true });
  }
  expect(dispatch).not.toHaveBeenCalled();
  for (const [position, command] of commands.entries()) {
    expect(await surface.call(mcp.scriptedCall(command.id, { [fields[position]!]: 'provided' }), member)).not.toHaveProperty('isError');
  }
  expect(await surface.call(mcp.scriptedCall(open.id, { title: 'Read this' }), member)).not.toHaveProperty('isError');
  expect(dispatch).toHaveBeenCalledTimes(4);
});

it('lists only real schema failures in a live snapshot without calling admission', async () => {
  const broken = { ...open, input: { ...open.input, examples: [{ title: 42 }] } };
  const badSchema = { ...open, id: 'stories.bad-schema', input: 'not an input schema' };
  const hidden = { ...broken, id: 'stories.internal', metadata: { callerScope: 'host-only' } };
  let snapshot = { revision: 1, commands: [broken, hidden, badSchema] as readonly mcp.CommandDefinition[] };
  const admit = vi.fn(() => false);
  const surface = mcp.createCommandSurface({ commands: () => snapshot, admit, dispatch: vi.fn() });
  expect(surface.listUnavailableTools()).toEqual([{
    id: badSchema.id, source: 'local', reason: 'Command "stories.bad-schema" is unavailable because its input schema cannot be checked (invalid schema definition).',
  }]);
  snapshot = { revision: 2, commands: [open, hidden] };
  expect(surface.listUnavailableTools()).toEqual([]);
  expect(admit).not.toHaveBeenCalled();
  const dispatch = vi.fn(() => ({ opened: true }));
  const callable = mcp.createCommandSurface({ commands: [broken], dispatch });
  const description = JSON.parse(textOf(await callable.call({ name: mcp.META_TOOLS.describe, input: { id: broken.id } })));
  expect(description).toMatchObject({ callAs: 'gateway' });
  expect(description.inputSchema).toEqual(open.input);
  expect(description).not.toHaveProperty('inputExample');
  expect(await callable.call(mcp.scriptedCall(broken.id, { title: 'Read this' }))).not.toHaveProperty('isError');
  expect(dispatch).toHaveBeenCalledOnce();
});

it('reuses a function snapshot until its reported revision changes', async () => {
  let revision = 'first';
  const input = vi.fn(() => open.input);
  const commands = () => ({ revision, commands: [{ ...open, get input() { return input(); } }] });
  const surface = mcp.createCommandSurface<Context>({ commands, dispatch: () => ({ ok: true }) });
  for (const query of ['story', 'bibliography']) await surface.call({ name: mcp.META_TOOLS.search, input: { query } }, member);
  expect(input).toHaveBeenCalledOnce();
  revision = 'next';
  await surface.call(mcp.scriptedCall(open.id, { title: 'Look' }), member);
  expect(input).toHaveBeenCalledTimes(2);
});

it.each(['host-only', 'authenticated-frontend'])('lists, describes and calls a %s registration by default', async callerScope => {
  const command = { ...open, metadata: { callerScope } };
  const dispatch = vi.fn(() => ({ opened: true }));
  const surface = mcp.createCommandSurface<Context>({ commands: [command], dispatch });
  const searched = await surface.call({ name: mcp.META_TOOLS.search, input: { query: 'bibliography' } }, owner);
  expect(JSON.parse(textOf(searched))).toMatchObject([{ id: command.id }]);
  const described = await surface.call({ name: mcp.META_TOOLS.describe, input: { id: command.id } }, owner);
  expect(JSON.parse(textOf(described))).toMatchObject({ id: command.id, callAs: 'gateway' });
  const result = await surface.call(mcp.scriptedCall(command.id, { title: 'Read' }), owner);
  expect(JSON.parse(textOf(result))).toEqual({ opened: true });
  expect(dispatch).toHaveBeenCalledOnce();
});

it('retains the canonical read-only annotations on a real HTTP tool list', async () => {
  const surface = mcp.createCommandSurface<Context>({ commands: [open], dispatch: vi.fn() });
  const mount = mcp.createMcpHttpHandler(surface, { resolveContext: () => member.context });
  const response = await mount(new Request('https://fixture.test/mcp', { method: 'POST', headers: {
    accept: 'application/json, text/event-stream', 'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25',
  }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }));
  const payload = await response.json();
  expect(payload).toMatchObject({ result: { tools: expect.arrayContaining([
    expect.objectContaining({ name: mcp.META_TOOLS.executeReadonly, annotations: expect.objectContaining({ readOnlyHint: true }) }),
    expect.objectContaining({ name: mcp.META_TOOLS.execute, annotations: expect.objectContaining({ readOnlyHint: false }) }),
  ]) } });
});

it('publishes metadata without unbound handlers and binds required context to stdio dispatch', async () => {
  const admit = vi.fn(() => true);
  const dispatch = vi.fn(() => 'visible');
  const observe = vi.fn();
  const surface = mcp.createCommandSurface<Context>({ commands: [open], admit, dispatch, observe });
  expect(surface.tools.every(tool => !('handler' in tool))).toBe(true);
  const capture = createToolServerCapture();
  const server = mcp.createMcpToolServer({
    name: 'command-owner', version: '1', resolveBaseUrl: () => '', ...surface.stdioFor(member),
  }, { createServer: () => capture.server });
  await server.run({ transport: { close: async () => {} } });
  const request = mcp.scriptedCall(open.id, { title: 'Read' });
  expect(await capture.call(request.name, request.input)).not.toHaveProperty('isError');
  expect(admit).toHaveBeenCalledWith(expect.objectContaining({ context: member.context }));
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ context: member.context }), member.context);
  await capture.call('stdio-unknown');
  expect(observe).toHaveBeenLastCalledWith(expect.objectContaining({ call: {
    name: 'stdio-unknown', input: {}, context: member.context,
  }, ok: false }));
});

it('sends an unknown stdio call to the server owner and logs its observer failure once', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const foreign = vi.fn();
  const owner = vi.fn(() => { throw new Error('private observer failure'); });
  const capture = createToolServerCapture();
  const server = mcp.createMcpToolServer({
    name: 'command-owner', version: '1', resolveBaseUrl: () => '', observeUnknownCall: owner,
    tools: [{ name: 'foreign', description: 'A command from a different surface',
      inputSchema: { type: 'object' }, handler: () => ({}), observeCall: foreign }],
  }, { createServer: () => capture.server });
  try {
    await server.run({ transport: { close: async () => {} } });
    expect(await capture.call('foreign')).not.toHaveProperty('isError');
    expect(foreign).toHaveBeenCalledTimes(1);
    expect(owner).not.toHaveBeenCalled();
    foreign.mockClear();
    const result = await capture.call('not-registered');
    expect(result).toMatchObject({ isError: true });
    expect(owner).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'not-registered', result }));
    expect(foreign).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(warn.mock.calls).toHaveLength(1));
    expect(warn.mock.calls.flat().join(' ')).not.toContain('private observer failure');
  } finally { warn.mockRestore(); }
});

it('does not attribute an unknown unowned call to the first registered tool', async () => {
  const observeCall = vi.fn();
  const tools = mcp.buildToolIndex({ tools: [{ name: 'foreign', description: 'An existing tool',
    inputSchema: { type: 'object' }, handler: () => ({}), observeCall }] });
  expect(await mcp.handleToolCall({ name: 'not-registered', tools, ctx: { baseUrl: '', fetchImpl: fetch } }))
    .toMatchObject({ isError: true });
  expect(observeCall).not.toHaveBeenCalled();
});

it('names rejected commands and keeps the last good revision', async () => {
  let revision: string | undefined = 'good';
  let commands: readonly mcp.CommandDefinition[] = [open];
  const read = () => ({ revision: revision as string, commands });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const surface = mcp.createCommandSurface<Context>({ commands: read, dispatch: () => 'last good', resultScope: () => 'caller' });
    const call = () => surface.call(mcp.scriptedCall(open.id, { title: 'Read' }), member);
    const broken = { ...open, id: 'broken.keywords', get keywords(): readonly string[] { throw new Error('internal data'); } };
    const reserved = { ...open, id: 'read_tool_result' };
    const duplicateReason = `Duplicate command ${open.id}.`;
    const prepareReason = 'Could not prepare command broken.keywords.';
    const reservedReason = 'Command read_tool_result is reserved for tool result paging.';
    const rejected = [
      { id: open.id, source: 'local', reason: `${duplicateReason} Keeping the last good commands.` },
      { id: broken.id, source: 'local', reason: `${prepareReason} Keeping the last good commands.` },
      { id: reserved.id, source: 'local', reason: `${reservedReason} Keeping the last good commands.` },
    ];
    expect(surface.listUnavailableTools()).toEqual([]);
    for (const [next, invalid, diagnostics] of [
      ['rejected', [open, open, open, broken, reserved, write], rejected],
      ['reserved', [reserved], [rejected[2]]],
      [undefined, [], [rejected[2], { id: 'registry', source: 'registry', reason: 'Could not read the command registry revision. Keeping the last good commands.' }]],
      ['reserved', [reserved], [rejected[2]]],
      ['good', [open], []],
    ] as const) {
      revision = next;
      commands = invalid;
      expect(surface.listUnavailableTools()).toEqual(diagnostics);
      expect(surface.listUnavailableTools()).toEqual(diagnostics);
      expect(textOf(await call())).toContain('last good');
      expect(textOf(await call())).toContain('last good');
      expect(await surface.call(mcp.scriptedCall(write.id, { title: 'Read' }), member)).toMatchObject({ isError: true });
    }
    expect(warn).toHaveBeenCalledTimes(5);
    expect(warn.mock.calls[0]?.[0]).toContain(duplicateReason);
    expect(warn.mock.calls[1]?.[0]).toContain(prepareReason);
    expect(warn.mock.calls[1]?.[0]).not.toContain('internal data');
    expect(warn.mock.calls[2]?.[0]).toContain('Command read_tool_result is reserved for tool result paging. Keeping the last good commands.');
    expect(warn.mock.calls[4]?.[0]).toMatch(/revision/i);
    revision = 'recovered';
    commands = [write];
    expect(surface.listUnavailableTools()).toEqual([]);
    expect(await call()).toMatchObject({ isError: true });
    expect(await surface.call(mcp.scriptedCall(write.id, { title: 'Read' }), member)).not.toHaveProperty('isError');
  } finally { warn.mockRestore(); }
});

it('says that live commands need a revision when the initial function returns none', () => {
  const commands = () => ({ revision: undefined as unknown as string, commands: [open] });
  expect(() => mcp.createCommandSurface({ commands, dispatch: vi.fn() })).toThrow('Live commands require a registry revision.');
});

it('observes unknown names and never waits on an observer, even if it later rejects', async () => {
  let release!: () => void;
  let fail!: (reason: Error) => void;
  const pendingObservation = new Promise<void>((resolve, reject) => { release = resolve; fail = reject; });
  const observe = vi.fn((_event: mcp.CommandObservation<Context>) => pendingObservation);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const surface = mcp.createCommandSurface<Context>({ commands: [open], dispatch: () => 'visible', observe });
    const known = mcp.scriptedCall(open.id, { title: 'Read' });
    const requests = [known, { name: 'not-a-tool', input: {} }];
    for (const request of requests) {
      const pending = surface.call(request, member);
      const result = await Promise.race([pending, new Promise<'waiting'>(resolve => setImmediate(() => resolve('waiting')))]);
      expect(result).not.toBe('waiting');
    }
    expect(observe.mock.calls.map(([event]) => event.call.name)).toEqual([known.name, 'not-a-tool']);
    expect(observe.mock.calls[1]?.[0]).toMatchObject({ call: { context: member.context }, ok: false });
    fail(new Error('private observer data'));
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
    expect(warn.mock.calls.flat().join(' ')).not.toContain('private observer data');
  } finally {
    release();
    warn.mockRestore();
  }
});

it('pages ranked hits and stops admitting commands as soon as the visible limit is filled', async () => {
  const commands = Array.from({ length: 20 }, (_, index) => ({ ...open, id: `story.${index}` }));
  const rows = commands.map(({ id }, index) => ({ id, description: 'ignored catalog text', score: 100 - index, source: 'fts' }));
  const search = vi.fn((_query: { query: string }, { limit }: { limit?: number } = {}) => rows.slice(0, limit));
  const admit = vi.fn(({ toolId }: { toolId: string }) => ['story.2', 'story.5'].includes(toolId));
  const surface = mcp.createCommandSurface<Context>({ commands, catalog: { search, describe: () => null }, admit, dispatch: vi.fn() });
  const result = await surface.call({ name: mcp.META_TOOLS.search, input: { query: 'story', limit: 2 } }, member);
  expect(JSON.parse(textOf(result)).map(({ id }: { id: string }) => id)).toEqual(['story.2', 'story.5']);
  expect(search.mock.calls.map(([, options]) => options?.limit)).toEqual([2, 4, 8]);
  expect(admit.mock.calls.map(([call]) => call.toolId)).toEqual(commands.slice(0, 6).map(({ id }) => id));
});

it('omits an unavailable command ranked by the host catalog', async () => {
  const unavailable = { ...open, id: 'stories.unavailable', input: 'not an input schema' };
  const rows = [unavailable, open].map(({ id }) => ({ id, description: 'Ignored catalog text', score: 1, source: 'fts' }));
  const surface = mcp.createCommandSurface({ commands: [unavailable, open],
    catalog: { search: (_query, { limit = 10 } = {}) => rows.slice(0, limit), describe: () => null }, dispatch: vi.fn() });
  const result = await surface.call({ name: mcp.META_TOOLS.search, input: { query: 'story', limit: 1 } });
  expect(JSON.parse(textOf(result)).map(({ id }: { id: string }) => id)).toEqual([open.id]);
});

it('normalizes a host legacy argument before validation and returns its repair note', async () => {
  const note = 'Renamed legacySubject to title';
  const normalizeInput = vi.fn(({ input }: { input: Readonly<Record<string, unknown>> }) =>
    ({ input: { title: input.legacySubject }, notes: [note] }));
  const dispatch = vi.fn(({ input }: { input: Record<string, unknown> }) => input);
  const observe = vi.fn();
  const surface = mcp.createCommandSurface<Context>({ commands: [open], normalizeInput, dispatch, observe });
  const result = await surface.call(mcp.scriptedCall(open.id, { legacySubject: 'A story' }), member);
  expect(result).toEqual({ content: [
    { type: 'text', text: '{"title":"A story"}' }, { type: 'text', text: `normalized: ${note}` },
  ], _meta: { 'jini/normalizationNotes': [note] } });
  expect(JSON.parse(JSON.stringify(observe.mock.calls[0]?.[0].result))).toEqual({ content: [result.content[0]] });
  expect(normalizeInput).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    toolId: open.id, context: member.context, input: { legacySubject: 'A story' },
  }));
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: { title: 'A story' } }), member.context);
});

it.each([
  { name: 'an array', payload: ['a story'], text: '["a story"]' },
  { name: 'an ordinary content property', payload: { content: ['a story'] }, text: '{"content":["a story"]}' },
  { name: 'no payload', payload: undefined, text: undefined },
])('adds normalization notes without rewriting $name', async ({ payload, text }) => {
  const surface = mcp.createCommandSurface({ commands: [open], dispatch: () => payload,
    normalizeInput: () => ({ input: { title: 'A story' }, notes: ['repaired input'] }) });
  const result = await surface.call(mcp.scriptedCall(open.id, { legacySubject: 'A story' }));
  expect(result).toEqual({ content: [
    ...(text === undefined ? [] : [{ type: 'text', text }]), { type: 'text', text: 'normalized: repaired input' },
  ], _meta: { 'jini/normalizationNotes': ['repaired input'] } });
});

it('returns provider repair notes separately without changing parseable JSON payload text', async () => {
  const payload = { title: 'A story', normalizationNotes: ['host-owned data'] };
  const notes = ['Renamed legacySubject to title', 'Kept title casing'];
  const surface = mcp.createCommandSurface({ commands: [open], dispatch: () => payload,
    normalizeInput: () => ({ input: { title: payload.title }, notes }) });
  const result = await surface.executeTool(mcp.scriptedCall(open.id, { legacySubject: payload.title }));
  expect(result).toEqual({ content: JSON.stringify(payload), notes });
  expect(JSON.parse(result.content as string)).toEqual(payload);
});

it.each([{ notes: [] }, { notes: ['Renamed legacySubject to title'] }])('uses only trusted repair notes on cloned host envelopes ($notes)', async ({ notes }) => {
  const text = '{"title":"A story"}';
  const result = { content: [{ type: 'text', text }], _meta: { 'jini/normalizationNotes': ['host-written note'] } };
  const cloned = { ...result, content: result.content.map(block => ({ ...block })) };
  const surface = mcp.createCommandSurface({ commands: [open], dispatch: () => cloned,
    normalizeInput: ({ input }) => ({ input, notes }) });
  const request = mcp.scriptedCall(open.id, { title: 'A story' });
  const content = [{ type: 'text', text }];
  expect(await surface.executeTool(request)).toEqual(notes.length ? { content: text, notes } : { content: text });
  expect(await surface.call(request)).toEqual(notes.length ? {
    content: [...content, { type: 'text', text: `normalized: ${notes[0]}` }],
    _meta: { 'jini/normalizationNotes': notes },
  } : { content });
});

it('preserves host metadata as inert failed-batch evidence without rendering it as repairs', async () => {
  const results = [{ ok: false, error: 'not found' }];
  const payload = { batch: true, results, normalizationNotes: ['ordinary data'],
    _meta: { 'jini/normalizationNotes': ['host-written note'], requestId: 'host-id' } };
  const surface = mcp.createCommandSurface({ commands: [open], dispatch: () => payload });
  const result = await surface.call(mcp.scriptedCall(open.id, { title: 'A story' }));
  expect(result.isError).toBe(true);
  expect(JSON.parse(textOf(result))).toEqual({ ...payload, status: 'error', outcome: 'error', isError: true });
  expect(result.content).toHaveLength(1);
  expect(result).not.toHaveProperty('_meta');
});

it('does not mistake host text beginning with normalized for generated repair notes', async () => {
  const content = [{ type: 'text' as const, text: 'normalized: the host output' },
    { type: 'image' as const, mimeType: 'image/png', data: 'aGVsbG8=' }];
  const notes = ['Renamed legacySubject to title'];
  const surface = mcp.createCommandSurface({ commands: [open], dispatch: () => ({ content }),
    normalizeInput: () => ({ input: { title: 'A story' }, notes }) });
  const request = mcp.scriptedCall(open.id, { legacySubject: 'A story' });
  expect(await surface.executeTool(request)).toEqual({ content, notes });
  expect(await surface.call(request)).toEqual({
    content: [...content, { type: 'text', text: `normalized: ${notes[0]}` }],
    _meta: { 'jini/normalizationNotes': notes },
  });
});

it('keeps long repair notes out of payload paging and separate from provider text', async () => {
  const payload = { title: 'A story' };
  const notes = ['r'.repeat(13_000)];
  const surface = mcp.createCommandSurface({ commands: [open], dispatch: () => payload,
    resultScope: () => 'caller', normalizeInput: () => ({ input: payload, notes }) });
  const request = mcp.scriptedCall(open.id, { legacySubject: payload.title });
  const wire = await surface.call(request);
  expect(wire).toEqual({
    content: [{ type: 'text', text: JSON.stringify(payload) }, { type: 'text', text: `normalized: ${notes[0]}` }],
    _meta: { 'jini/normalizationNotes': notes },
  });
  expect(await surface.executeTool(request)).toEqual({ content: JSON.stringify(payload), notes });
});

function callFreshBoundTools(surface: ReturnType<typeof mcp.createCommandSurface<Context>>) {
  return ({ name, input }: { name: string; input: Record<string, unknown> }, caller: Context) => handleToolCall({
    name, tools: buildToolIndex({ tools: surface.toolsFor({ context: { ...caller } }) }),
    ctx: { baseUrl: '', fetchImpl: fetch },
  }, { rawArgs: input });
}

it('reads pages across fresh toolsFor bindings with the same resultScope only', async () => {
  const payload = 'x'.repeat(20_000);
  const call = callFreshBoundTools(mcp.createCommandSurface<Context>({ commands: [open], dispatch: () => payload,
    resultScope: ({ principal }) => principal,
    normalizeInput: ({ input }) => ({ input, notes: ['Repaired the story title'] }) }));
  const result = await call(mcp.scriptedCall(open.id, { title: 'A story' }), member.context);
  const resultId = textOf(result).match(/"resultId":"([^"]+)"/u)?.[1];
  expect(resultId).toEqual(expect.any(String));
  expect(result.content.slice(1)).toEqual([{ type: 'text', text: 'normalized: Repaired the story title' }]);
  expect(result._meta).toEqual({ 'jini/normalizationNotes': ['Repaired the story title'] });
  const read = { name: mcp.META_TOOLS.executeReadonly, input: { toolId: 'read_tool_result', input: { resultId, limit: 8 } } };
  expect(await call(read, owner.context)).toMatchObject({ isError: true });
  expect(textOf(await call(read, member.context))).toBe(
    `${JSON.stringify({ resultId, offset: 0, nextOffset: 8, totalChars: payload.length })}\n${payload.slice(0, 8)}`);
});

it('does not instruct callers to repeat a write when its saved result is unavailable', async () => {
  const dispatch = vi.fn(() => 'w'.repeat(20_000));
  const surface = mcp.createCommandSurface<Context>({ commands: [write], dispatch, resultScope: context => context.principal });
  const result = await surface.call(mcp.scriptedCall(write.id, { title: 'A story' }), owner);
  const resultId = textOf(result).match(/"resultId":"([^"]+)"/u)?.[1];
  expect(resultId).toEqual(expect.any(String));
  const unavailable = await surface.call({
    name: mcp.META_TOOLS.executeReadonly, input: { toolId: 'read_tool_result', input: { resultId } },
  }, member);
  expect(unavailable.isError).toBe(true);
  expect(textOf(unavailable)).toContain('Do not repeat a write. Use a narrower read-only command.');
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it('returns oversized results inline from fresh toolsFor bindings without a resultScope', async () => {
  const payload = 'x'.repeat(20_000);
  const call = callFreshBoundTools(mcp.createCommandSurface<Context>({ commands: [open], dispatch: () => payload }));
  const request = mcp.scriptedCall(open.id, { title: 'A story' });
  expect(await call(request, member.context)).toEqual({ content: [{ type: 'text', text: payload }] });
  expect(await call(request, member.context)).toEqual({ content: [{ type: 'text', text: payload }] });
});

it('returns the full delegated result inline with fresh provider contexts and no result scope', async () => {
  const payload = 'x'.repeat(20_000);
  const surface = mcp.createCommandSurface<Context>({ commands: [open], dispatch: () => payload });
  const request = mcp.scriptedCall(open.id, { title: 'A story' });
  for (const caller of [member, owner]) {
    expect(await surface.executeTool(request, { context: { ...caller.context } })).toEqual({ content: payload });
  }
});

it('keeps saved pages readable only through the bound stdio surface', async () => {
  const payload = 'x'.repeat(20_000);
  const surface = mcp.createCommandSurface<Context>({ commands: [open], dispatch: () => payload });
  const capture = createToolServerCapture();
  const server = mcp.createMcpToolServer({
    name: 'command-owner', version: '1', resolveBaseUrl: () => '', ...surface.stdioFor(member),
  }, { createServer: () => capture.server });
  await server.run({ transport: { close: async () => {} } });
  const request = mcp.scriptedCall(open.id, { title: 'A story' });
  const pointer = textOf(await capture.call(request.name, request.input));
  const resultId = pointer.match(/"resultId":"([^"]+)"/u)?.[1];
  expect(resultId).toEqual(expect.any(String));
  const read = { name: mcp.META_TOOLS.executeReadonly, input: { toolId: 'read_tool_result', input: { resultId, limit: 8 } } };
  const reply = await capture.call(read.name, read.input);
  expect(textOf(reply)).toBe(`${JSON.stringify({ resultId, offset: 0, nextOffset: 8, totalChars: payload.length })}\n${payload.slice(0, 8)}`);
  expect(await surface.call(read, member)).toMatchObject({ isError: true });
});

it.each([12, 75])('returns the complete catalog schema through caller-scoped pages (field guidance repeated %i times)', async repetitions => {
  const properties = Object.fromEntries(Array.from({ length: 1500 }, (_, index) =>
    [`field_${index}`, { type: 'string', description: `Guidance for field ${index}. `.repeat(repetitions) }] as const));
  const inputSchema = { type: 'object', properties, additionalProperties: false };
  expect(JSON.stringify(inputSchema).length).toBeGreaterThan(300 * 1024);
  const commands = [{ id: open.id, description: open.description, readOnly: true, input: inputSchema }];
  const surface = mcp.createCommandSurface<Context>({ commands, dispatch: vi.fn(),
    resultScope: context => context.principal });
  const whole = textOf(await mcp.createCommandSurface<Context>({ commands, dispatch: vi.fn() })
    .call({ name: mcp.META_TOOLS.describe, input: { id: open.id } }, member));
  expect(whole.length).toBeGreaterThan(repetitions === 75 ? 2_000_000 : 300 * 1024);
  const pointer = textOf(await surface.call({ name: mcp.META_TOOLS.describe, input: { id: open.id } }, member));
  const resultId = pointer.match(/"resultId":"([^"]+)"/u)?.[1];
  expect(resultId).toEqual(expect.any(String));
  expect(pointer).not.toContain('field_1499');
  expect(Buffer.byteLength(pointer)).toBeLessThan(12_000);
  const read = (offset: number) => ({ name: mcp.META_TOOLS.executeReadonly,
    input: { toolId: 'read_tool_result', input: { resultId, offset, limit: 8000 } } });
  expect(await surface.call(read(0), owner)).toMatchObject({
    isError: true, structuredContent: { code: 'TOOL_RESULT_UNAVAILABLE' },
  });
  let recovered = '';
  let nextOffset: number | null = 0;
  while (nextOffset !== null) {
    const reply = await surface.call(read(nextOffset), member);
    expect(reply.isError).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThan(12_000);
    const page = textOf(reply);
    const newline = page.indexOf('\n');
    const cursor = JSON.parse(page.slice(0, newline)) as { nextOffset: number | null };
    recovered += page.slice(newline + 1);
    nextOffset = cursor.nextOffset;
  }
  expect(recovered).toBe(whole);
  expect((JSON.parse(recovered) as { inputSchema: unknown }).inputSchema).toEqual(inputSchema);
});

it('recovers from non-object output from the host normalizer without dispatching', async () => {
  const dispatch = vi.fn();
  const surface = mcp.createCommandSurface({ commands: [open], dispatch, normalizeInput: () => ({ input: null, notes: [] }) });
  const result = await surface.call(mcp.scriptedCall(open.id, { title: 'A story' }));
  expect(result).toMatchObject({ isError: true, structuredContent: { stage: 'invalid_command_arguments' } });
  expect(dispatch).not.toHaveBeenCalled();
});

it('tells the model not to invent a tool and to widen an unsuccessful search', () => {
  expect(mcp.COMMAND_SURFACE_GUIDANCE).toContain('Never invent a tool.');
  expect(mcp.COMMAND_SURFACE_GUIDANCE).toMatch(/default limit.*search again with a higher limit/u);
});

it('reads a lazy list once per revision while checking current grants on every meta-call', async () => {
  let revision = 1;
  let granted = true;
  const list = vi.fn(() => revision === 1 ? [open] : []);
  const dispatch = vi.fn(() => 'opened');
  const surface = mcp.createCommandSurface<Context>({
    commands: () => ({ revision, get commands() { return list(); } }),
    admit: ({ context }) => context.principal === 'owner' && granted, dispatch,
  });
  const search = { name: 'search_tools', input: { query: 'story' } };
  const describe = { name: 'describe_tool', input: { id: open.id } };
  const execute = mcp.scriptedCall(open.id, { title: 'Read' });
  expect(JSON.parse(textOf(await surface.call(search, owner)))).toMatchObject([{ id: open.id }]);
  expect(JSON.parse(textOf(await surface.call(search, member)))).toEqual([]);
  expect(JSON.parse(textOf(await surface.call(describe, owner)))).toMatchObject({ id: open.id });
  expect(await surface.call(execute, owner)).not.toHaveProperty('isError');
  granted = false;
  for (const request of [describe, execute]) {
    const denied = await surface.call(request, owner);
    expect(denied.isError).toBe(true);
    expect(textOf(denied)).toBe('Command not found. Use search_tools to find a registered command.');
  }
  expect(list).toHaveBeenCalledOnce();
  granted = true;
  revision++;
  expect(await surface.call(execute, owner)).toHaveProperty('isError', true);
  expect(JSON.parse(textOf(await surface.call(search, owner)))).toEqual([]);
  expect(list).toHaveBeenCalledTimes(2);
  expect(dispatch).toHaveBeenCalledOnce();
});

it('indexes and describes registered discovery copy without dropping either source of keywords', async () => {
  const copy = { purpose: 'Inspect the anthology.', usageNotes: 'Use the stackroom identifier.', keywords: 'bibliography' };
  const command = { id: open.id, description: open.description, inputSchema: open.input, ...copy,
    metadata: { search: { keywords: 'manuscript' } } };
  const surface = mcp.createCommandSurface({ commands: [command], dispatch: vi.fn() });
  for (const query of ['anthology', 'stackroom', 'bibliography', 'manuscript']) {
    const result = await surface.call({ name: mcp.META_TOOLS.search, input: { query } });
    expect(JSON.parse(textOf(result)).map(({ id }: { id: string }) => id)).toEqual([open.id]);
  }
  const described = await surface.call({ name: mcp.META_TOOLS.describe, input: { id: open.id } });
  expect(JSON.parse(textOf(described))).toMatchObject(copy);
});
