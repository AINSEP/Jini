import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({ getDaemonJson: vi.fn(), postDaemonJson: vi.fn() }));
const { getDaemonJson, postDaemonJson } = hoisted;
vi.mock('../../daemon-client.js', () => hoisted);

import { TOOL_CATALOG_TOOLS, createToolCatalogTools, describeToolTool, fetchStartupToolDescriptors, searchToolsTool } from '../tool-catalog-tools.js';
import { buildToolIndex, handleToolCall, type McpToolContext } from '../../tool-protocol.js';
import { createToolResultPages } from '../../tool-result-pages.js';

const ctx: McpToolContext = { baseUrl: 'http://d.example', fetchImpl: fetch };
const fallbackSignature = 'call describe_tool for the arguments';

it('batch startup skips gateway-only descriptors but rejects frontend-only descriptors', async () => {
  const normal = { id: 'catalog.read', description: 'Read the catalog', readOnly: true, inputSchema: { type: 'object' } };
  const gateway = { ...normal, id: 'browser.read', metadata: { mcpGatewayOnly: true } };
  const frontend = { ...normal, id: 'frontend.read', metadata: { callerScope: 'authenticated-frontend', mcpGatewayOnly: true } };
  postDaemonJson.mockResolvedValueOnce({ descriptors: [normal, gateway] })
    .mockResolvedValueOnce({ descriptors: [normal, frontend] });

  await expect(fetchStartupToolDescriptors({ ids: [normal.id, gateway.id], ctx })).resolves.toEqual([normal]);
  await expect(fetchStartupToolDescriptors({ ids: [normal.id, frontend.id], ctx }))
    .rejects.toThrow("Tool 'frontend.read' is unavailable for this caller");
});

describe('createToolCatalogTools', () => {
  it('keeps the stock declarations and daemon search and describe behavior', async () => {
    const [search, describe] = createToolCatalogTools();
    expect(TOOL_CATALOG_TOOLS).toEqual([searchToolsTool, describeToolTool]);
    expect({ ...search, handler: null }).toEqual({ ...searchToolsTool, handler: null });
    expect({ ...describe, handler: null }).toEqual({ ...describeToolTool, handler: null });
    const hits = [{ id: 'lookup', description: 'Look up a record.', source: 'engine', score: 0.9 }];
    getDaemonJson.mockResolvedValue({ hits });
    await expect(search.handler({ args: { query: 'lookup' }, ctx })).resolves.toEqual([{ ...hits[0], inputSignature: fallbackSignature }]);
    getDaemonJson.mockResolvedValue({ id: 'lookup', inputSchema: { type: 'object' } });
    const call = { args: { id: 'lookup' }, ctx };
    expect(await describe.handler(call)).toEqual(await describeToolTool.handler(call));
    getDaemonJson.mockReset();
  });

  it('keeps discovery staged, uses caller-scoped results and never publishes a host schema', async () => {
    const hit = { id: 'draft.list', description: 'List drafts', source: 'workspace', score: 1 };
    const descriptor = { ...hit, inputSchema: { type: 'object' } };
    const search = vi.fn(async () => [descriptor]);
    const describe = vi.fn(async ({ id }: { id: string }) => id === hit.id ? descriptor : undefined);
    const publishTool = vi.fn(async () => ({ wireName: 'wrong' }));
    const definitions = createToolCatalogTools({ search, describe }, {
      executeInstruction: ({ descriptor }) => `Use host_execute with ${descriptor.id}`,
      unavailableReason: 'This workspace cannot disclose that tool.',
      hints: { sources: ['workspace'], keywords: ['draft'] },
    });
    expect(definitions.map(tool => tool.name)).toEqual(['search_tools', 'describe_tool']);
    expect(definitions[0].description).toContain('workspace');
    expect(definitions[0].description).toContain('draft');
    expect(definitions[0].description).not.toContain('execute_delegated_tool');
    const binding = { tools: buildToolIndex({ tools: definitions }), ctx: { ...ctx, publishTool } };
    const searched = await handleToolCall({ name: 'search_tools', ...binding }, { rawArgs: { query: 'drafts', max_results: 3 } });
    expect(searched).toMatchObject({ content: [{ type: 'text', text: expect.stringContaining('draft.list') }] });
    expect(JSON.stringify(searched)).not.toContain('inputSchema');
    expect(search).toHaveBeenCalledExactlyOnceWith({ query: 'drafts' }, { limit: 3 });
    expect(describe).not.toHaveBeenCalled();
    await expect(definitions[1].handler({ args: { id: 'draft.list' }, ctx: binding.ctx }))
      .resolves.toEqual({ ...descriptor, callAs: 'gateway', call: 'Use host_execute with draft.list' });
    await expect(definitions[1].handler({ args: { id: 'hidden' }, ctx: binding.ctx }))
      .rejects.toThrow('This workspace cannot disclose that tool.');
    expect(publishTool).not.toHaveBeenCalled();
  });

  it('returns the host safe reason when scoped search is unavailable', async () => {
    const [search] = createToolCatalogTools({ search: () => undefined, describe: () => undefined }, {
      executeInstruction: () => 'Use host_execute', unavailableReason: 'Catalog is not connected for this workspace.',
    });
    await expect(search.handler({ args: { query: 'drafts' }, ctx })).rejects.toThrow('Catalog is not connected for this workspace.');
  });
});

describe('search_tools no-match guidance', () => {
  const hint = 'This capability is not available here. Tell the user instead of searching again.';
  const weak = ['a', 'b', 'c', 'd'].map((id, index) => ({
    id, description: 'List pages.', source: 'catalog', score: (4 - index) * 0.0000005,
  }));
  const strong = { id: 'billing.list', description: 'List customer invoices.', source: 'catalog', score: 2 };

  it.each(['daemon', 'host'])('drops weak tail hits when a strong match exists in %s mode', async mode => {
    const hits = [
      strong,
      { id: 'pages.list', description: 'List published pages.', source: 'catalog', score: 0.0000005 },
      { id: 'customers.list', description: 'List customer accounts.', source: 'catalog', score: 0.0000005 },
    ];
    if (mode === 'daemon') getDaemonJson.mockResolvedValueOnce({ hits });
    const [boundSearch] = createToolCatalogTools({ search: () => hits, describe: () => undefined }, {
      executeInstruction: () => 'Use host_execute',
    });
    const tool = mode === 'host' ? boundSearch : searchToolsTool;
    await expect(tool.handler({ args: { query: 'List customer invoices' }, ctx }))
      .resolves.toEqual([{ ...strong, inputSignature: fallbackSignature }]);
  });

  it('keeps a weak complete lexical match alongside the strong hit in rank order', async () => {
    const summary = 'List billing records.';
    const lexical = {
      id: 'invoices.list',
      description: summary + ' ' + 'Available for every billing account. '.repeat(10) + 'Filter by customer.',
      source: 'catalog',
      score: 0.0000005,
    };
    getDaemonJson.mockResolvedValueOnce({ hits: [strong, lexical] });
    await expect(searchToolsTool.handler({ args: { query: 'List customer invoices' }, ctx })).resolves.toEqual([
      { ...strong, inputSignature: fallbackSignature },
      { ...lexical, description: summary, inputSignature: fallbackSignature },
    ]);
  });

  it('keeps all unscored hits in rank order', async () => {
    const hits = [
      { id: 'pages.list', description: 'List published pages.', source: 'catalog' },
      { id: 'customers.list', description: 'List customer accounts.', source: 'catalog' },
    ];
    getDaemonJson.mockResolvedValueOnce({ hits });
    await expect(searchToolsTool.handler({ args: { query: 'List customer invoices' }, ctx }))
      .resolves.toEqual(hits.map(hit => ({ ...hit, inputSignature: fallbackSignature })));
  });

  it.each(['daemon', 'host'])('returns three ranked alternatives and a stop hint without replacing %s hits', async mode => {
    getDaemonJson.mockResolvedValueOnce({ hits: weak });
    const [boundSearch] = createToolCatalogTools({ search: () => weak, describe: () => undefined }, {
      executeInstruction: () => 'Use host_execute',
    });
    const tool = mode === 'host' ? boundSearch : searchToolsTool;
    const result = await handleToolCall({ name: tool.name, tools: buildToolIndex({ tools: [tool] }), ctx }, {
      rawArgs: { query: 'List customer invoices' },
    });
    const guidance = { matched: false, nearest: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], hint };
    expect(result).toEqual({ content: [{ type: 'text', text: JSON.stringify(weak.map(hit => ({ ...hit, inputSignature: fallbackSignature }))) },
      { type: 'text', text: JSON.stringify(guidance) }], structuredContent: guidance });
    getDaemonJson.mockReset();
  });

  it('returns the stop hint for an empty catalog response without inventing alternatives', async () => {
    getDaemonJson.mockResolvedValueOnce({ hits: [] });
    const result = await handleToolCall({ name: 'search_tools', tools: buildToolIndex({ tools: [searchToolsTool] }), ctx }, {
      rawArgs: { query: 'list customer invoices' },
    });
    const guidance = { matched: false, nearest: [], hint };
    expect(result).toEqual({ content: [{ type: 'text', text: '[]' },
      { type: 'text', text: JSON.stringify(guidance) }], structuredContent: guidance });
  });

  it('keeps the requested limit even if the catalog returned only one weak candidate', async () => {
    const search = vi.fn(() => weak.slice(0, 1));
    const [tool] = createToolCatalogTools({ search, describe: () => undefined }, {
      executeInstruction: () => 'Use host_execute',
    });
    const result = await handleToolCall({ name: tool.name, tools: buildToolIndex({ tools: [tool] }), ctx }, {
      rawArgs: { query: '??', limit: 1 },
    });
    expect(search).toHaveBeenCalledExactlyOnceWith({ query: '??' }, { limit: 1 });
    expect(result.structuredContent).toEqual({ matched: false, nearest: [{ id: 'a' }], hint });
  });

  it.each([0, 0.000001])('does not dismiss a complete lexical match with score %s', async score => {
    const hits = [{ id: 'page.list', description: 'List published pages.', source: 'engine', score }];
    getDaemonJson.mockResolvedValueOnce({ hits });
    await expect(searchToolsTool.handler({ args: { query: 'list published pages' }, ctx })).resolves.toEqual([{ ...hits[0], inputSignature: fallbackSignature }]);
  });
});

describe('TOOL_CATALOG_TOOLS', () => {
  it('publishes discovery guidance without hard-coded accuracy percentages, including nested parameter descriptions', () => {
    // Guard the advertised contract rather than comments or one particular percentage.
    const descriptions = JSON.stringify(TOOL_CATALOG_TOOLS, (key, value) =>
      key === 'handler' ? undefined : value);
    expect(descriptions).not.toMatch(/\d+(?:\.\d+)?\s*(?:%|percent\b)/i);
  });

  it('exports both tools with unique names', () => {
    expect(TOOL_CATALOG_TOOLS.map((t) => t.name)).toEqual(['search_tools', 'describe_tool']);
  });
});

describe('searchToolsTool', () => {
  it.each(['daemon', 'host'])('keeps a default %s search page inline even with 25-skill tools and leaves full descriptions to describe', async mode => {
    // The reported page held two hits because several plugins advertised all 25 skill summaries.
    const summary = 'Load installed workspace guidance.';
    const description = summary + ' ' + Array.from({ length: 25 }, (_, index) =>
      `Skill ${index}: ${'Detailed guidance for preparing and reviewing workspace projects. '.repeat(5)}`).join(' | ');
    const hits = Array.from({ length: 10 }, (_, index) => ({
      id: index < 3 ? `agent_plugin_workspace_${index}` : `workspace.list_${index}`,
      description: index < 3 ? description : 'List workspace records.', source: 'workspace', score: 10 - index,
    }));
    const full = hits[0]!;
    if (mode === 'daemon') getDaemonJson.mockResolvedValueOnce({ hits });
    const definitions = mode === 'daemon' ? TOOL_CATALOG_TOOLS : createToolCatalogTools({
      search: (_query, { limit = 10 } = {}) => hits.slice(0, limit),
      describe: () => full,
    }, { executeInstruction: () => 'Use host_execute' });
    const tools = buildToolIndex({ tools: definitions });
    const result = await handleToolCall({ name: 'search_tools', tools, ctx }, { rawArgs: { query: 'workspace' } });
    const pages = createToolResultPages({});
    const inline = pages.project({ result });
    expect(inline === result).toBe(true);
    const block = inline.content[0];
    if (block?.type !== 'text') throw new Error('Expected a JSON search result');
    expect(block.text.length).toBeLessThan(6_000);
    expect(JSON.parse(block.text)).toEqual(hits.map((hit, index) => ({ ...hit,
      description: index < 3 ? summary : hit.description, inputSignature: fallbackSignature,
    })));
    if (mode === 'daemon') getDaemonJson.mockResolvedValueOnce(full);
    await expect(definitions[1]!.handler({ args: { id: full.id }, ctx })).resolves.toMatchObject({ description });
  });

  it('bounds a long first sentence without losing the lexical match or passing through an oversized signature alias', async () => {
    const description = 'é'.repeat(350) + ' zebra';
    getDaemonJson.mockResolvedValueOnce({ hits: [{ id: 'animals', description, source: 'test', score: 0, signature: 'x'.repeat(301) }] });
    const result = await handleToolCall({ name: 'search_tools', tools: buildToolIndex({ tools: [searchToolsTool] }), ctx }, {
      rawArgs: { query: 'zebra' },
    });
    expect(result).not.toHaveProperty('structuredContent');
    const block = result.content[0];
    if (block?.type !== 'text') throw new Error('Expected a JSON search result');
    const [hit] = JSON.parse(block.text);
    expect(hit.description).toMatch(/^é+…$/u);
    expect(hit.description.length).toBeLessThanOrEqual(300);
    expect(hit).toMatchObject({ inputSignature: fallbackSignature });
    expect(hit).not.toHaveProperty('signature');
  });

  it('requires query', async () => {
    await expect(searchToolsTool.handler({ args: {}, ctx: ctx })).rejects.toThrow('query is required (string).');
  });

  it('omits limit from the query string when not supplied', async () => {
    getDaemonJson.mockResolvedValueOnce({ hits: [] });
    await searchToolsTool.handler({ args: { query: 'navigate page' }, ctx: ctx });
    expect(getDaemonJson).toHaveBeenCalledWith({ baseUrl: 'http://d.example', route: '/api/tools/search?q=navigate+page' }, { fetchImpl: ctx.fetchImpl });
  });

  it('omits a non-number limit (handler called directly, bypassing schema validation)', async () => {
    getDaemonJson.mockResolvedValueOnce({ hits: [] });
    await searchToolsTool.handler({ args: { query: 'navigate page', limit: '5' }, ctx: ctx });
    expect(getDaemonJson).toHaveBeenLastCalledWith({ baseUrl: 'http://d.example', route: '/api/tools/search?q=navigate+page' }, { fetchImpl: ctx.fetchImpl });
  });

  it('includes limit in the query string when supplied as a number', async () => {
    getDaemonJson.mockResolvedValueOnce({ hits: [] });
    await searchToolsTool.handler({ args: { query: 'navigate page', limit: 5 }, ctx: ctx });
    expect(getDaemonJson).toHaveBeenCalledWith({ baseUrl: 'http://d.example', route: '/api/tools/search?q=navigate+page&limit=5' }, { fetchImpl: ctx.fetchImpl });
  });

  it('returns the hits array from the daemon response', async () => {
    const hits = [{ id: 'page.fill', description: 'Fill a field', source: 'engine', score: 0.9 }];
    getDaemonJson.mockResolvedValueOnce({ hits });
    const result = await searchToolsTool.handler({ args: { query: 'fill' }, ctx: ctx });
    expect(result).toEqual([{ ...hits[0], inputSignature: fallbackSignature }]);
  });

  it('passes signatures through and publishes nothing on search', async () => {
    const hits = [{ id: 'files_0', description: 'List files.', source: 'files', score: 1, signature: 'root: string' }];
    const publishTool = vi.fn();
    getDaemonJson.mockResolvedValueOnce({ hits });
    expect(await searchToolsTool.handler({ args: { query: 'list files' }, ctx: { ...ctx, publishTool } })).toEqual([{ ...hits[0], inputSignature: 'root: string' }]);
    expect(publishTool).not.toHaveBeenCalled();
  });
});

describe('searchToolsTool.inputSchema limit bounds', () => {
  // The schema is the only thing standing between an agent-supplied `limit` and the
  // HTTP route, and the two must agree. `packages/http-kit/src/tool-catalog.ts`'s
  // `parseSearchInput` rejects a non-integer or `< 1` limit outright and clamps
  // anything above MAX_SEARCH_LIMIT, so a schema of bare `type: 'number'` lets
  // arguments through MCP validation that the route then refuses — the caller gets a
  // daemon-side error for input the tool declared acceptable.
  const tools = buildToolIndex({ tools: [searchToolsTool] });

  // These cases assert on whether the daemon was reached at all, so the shared
  // module-level mock must not carry calls in from earlier tests.
  beforeEach(() => {
    getDaemonJson.mockReset();
  });

  async function call(limit: unknown) {
    getDaemonJson.mockResolvedValueOnce({ hits: [] });
    return handleToolCall({ name: 'search_tools', tools, ctx }, { rawArgs: { query: 'q', limit } });
  }

  it('describes limit as an integer in the range the route actually accepts', () => {
    const limitSchema = (searchToolsTool.inputSchema.properties as Record<string, Record<string, unknown>>).limit;
    expect(limitSchema).toMatchObject({ type: 'integer', minimum: 1, maximum: 25 });
  });

  it('advertises max_results with the same bounds and an explicit normalization to limit', () => {
    const properties = searchToolsTool.inputSchema.properties as Record<string, Record<string, unknown>>;
    for (const key of ['type', 'minimum', 'maximum']) expect(properties.max_results?.[key]).toEqual(properties.limit?.[key]);
    expect(searchToolsTool.argumentNormalization?.aliases?.max_results).toBe('limit');
  });

  it.each([[0, 1], [-1, 1], [26, 25]])('repairs out-of-range limit %p to %p and forwards the bound to the daemon', async (limit, bound) => {
    const result = await call(limit);
    expect(result.isError).toBeUndefined();
    expect(getDaemonJson).toHaveBeenCalledWith(
      { baseUrl: 'http://d.example', route: `/api/tools/search?q=q&limit=${bound}` }, { fetchImpl: ctx.fetchImpl, diagnosticToolIds: ['search_tools'] },
    );
  });

  it.each([1.5])('rejects a non-integer limit %p instead of forwarding it to the daemon', async (limit) => {
    const result = await call(limit);
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('invalid arguments for search_tools');
    expect(getDaemonJson).not.toHaveBeenCalled();
  });

  it.each([1, 10, 25])('still accepts in-range limit %p', async (limit) => {
    const result = await call(limit);
    expect(result.isError).toBeUndefined();
    expect(getDaemonJson).toHaveBeenCalledWith(
      { baseUrl: 'http://d.example', route: `/api/tools/search?q=q&limit=${limit}` }, { fetchImpl: ctx.fetchImpl, diagnosticToolIds: ['search_tools'] },
    );
  });
});

describe('describeToolTool', () => {
  it('requires id', async () => {
    await expect(describeToolTool.handler({ args: {}, ctx: ctx })).rejects.toThrow('id is required (string).');
  });

  it('fetches the tool descriptor by id, URI-encoded', async () => {
    getDaemonJson.mockResolvedValueOnce({ id: 'page.fill', description: 'Fill a field' });
    const result = await describeToolTool.handler({ args: { id: 'page.fill' }, ctx: ctx });
    expect(getDaemonJson).toHaveBeenCalledWith({ baseUrl: 'http://d.example', route: '/api/tools/page.fill' }, { fetchImpl: ctx.fetchImpl });
    // A descriptor with no input schema is information only: it says so instead of promising a call.
    expect(result).toEqual({ id: 'page.fill', description: 'Fill a field', callAs: 'none' });
  });

  it('keeps schema-less descriptions informational and publishes only concrete fields the daemon described', async () => {
    const published: unknown[] = [];
    const publishing: McpToolContext = { ...ctx, publishTool: async ({ descriptor }) => { published.push(descriptor); return { wireName: descriptor.id }; } };
    getDaemonJson.mockResolvedValueOnce({ id: 'page.fill', description: 7, readOnly: 'yes' });
    await describeToolTool.handler({ args: { id: 'page.fill' }, ctx: publishing });
    getDaemonJson.mockResolvedValueOnce({ id: 'page.list', inputSchema: null });
    await describeToolTool.handler({ args: { id: 'page.list' }, ctx: publishing });
    getDaemonJson.mockResolvedValueOnce({ id: 'page.read', description: 'Read a page', readOnly: true, inputSchema: { type: 'object' } });
    await describeToolTool.handler({ args: { id: 'page.read' }, ctx: publishing });
    expect(published).toEqual([
      { id: 'page.read', description: 'Read a page', readOnly: true, inputSchema: { type: 'object' } },
    ]);
    // toEqual ignores undefined-valued keys; the published descriptor must not carry them at all.
    // UPDATED (803039f49): schema-less descriptors are no longer published, so the key set is pinned
    // on the one published descriptor.
    expect(Object.keys(published[0] as object)).toEqual(['id', 'description', 'readOnly', 'inputSchema']);
  });
});
