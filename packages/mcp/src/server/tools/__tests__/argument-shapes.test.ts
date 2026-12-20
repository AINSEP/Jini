import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildToolIndex, handleToolCall } from '../../tool-protocol.js';
import type { McpToolDef } from '../../tool-protocol.js';
import { describeToolTool, searchToolsTool, TOOL_CATALOG_TOOLS } from '../tool-catalog-tools.js';
import { getRunTool, RUN_TOOLS } from '../run-tools.js';
import { COMPONENT_CATALOG_TOOLS } from '../component-catalog-tools.js';
import { createExecuteDelegatedToolTool, createExecuteReadonlyDelegatedToolTool } from '../delegated-tool.js';

const completed = { status: 'completed', output: 'executed' };
const fetchImpl = vi.fn<typeof fetch>();
const ctx = { baseUrl: 'http://daemon.example', fetchImpl };

/** Exercises normalization, strict validation, handler dispatch, and the HTTP proxy together. */
function call({ tool, args }: { tool: McpToolDef; args: Record<string, unknown> }) {
  return handleToolCall({ name: tool.name, tools: buildToolIndex({ tools: [tool] }), ctx }, { rawArgs: args });
}

beforeEach(() => {
  fetchImpl.mockReset();
  fetchImpl.mockImplementation(async () => Response.json({ result: completed }));
});

it('every built-in tool declares the aliases and explicitly named arguments its guidance advertises', () => {
  const tools = [...RUN_TOOLS, ...TOOL_CATALOG_TOOLS, ...COMPONENT_CATALOG_TOOLS,
    createExecuteDelegatedToolTool({ runId: 'run' }), createExecuteReadonlyDelegatedToolTool({ runId: 'run' })];
  for (const tool of tools) {
    const properties = tool.inputSchema.properties ?? {};
    for (const [alias, canonical] of Object.entries(tool.argumentNormalization?.aliases ?? {})) {
      expect(properties, `${tool.name}: advertised alias ${alias}`).toHaveProperty(alias);
      expect(properties, `${tool.name}: canonical argument ${canonical}`).toHaveProperty(canonical);
    }
    // Match explicit input references, not output field names in return-shape documentation.
    const guidance = [tool.description, ...Object.values(properties).map(field => (field as { description?: string }).description)].join('\n');
    for (const match of guidance.matchAll(/(?:argument|parameter)\s+[`"']?(\w+)[`"']|[`"'](\w+)[`"']\s+(?:argument|parameter)/g)) {
      expect(properties, `${tool.name}: ${match[0]}`).toHaveProperty(match[1] ?? match[2]!);
    }
  }
});

describe('proxy argument recovery', () => {
  it('search_tools accepts max_results through strict dispatch and forwards its limit', async () => {
    const hit = { id: 'post.read', description: 'Read posts', source: 'fixture', score: 1 };
    fetchImpl.mockImplementation(async () => Response.json({ hits: [hit] }));
    const result = await call({ tool: searchToolsTool, args: { query: 'read posts', max_results: 3 } });
    expect(result.isError).toBeUndefined();
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify([{ ...hit, inputSignature: 'call describe_tool for the arguments' }]) }]);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://daemon.example/api/tools/search?q=read+posts&limit=3');
    expect(searchToolsTool.inputSchema.properties).toHaveProperty('max_results');
  });

  // The demo practice run (2026-11-02): Claude Code on Sonnet 5.5 sent `max_results: "8"`, was refused,
  // and spent a turn retrying with `limit: 8`. A canonical integer string means the integer.
  it.each([['max_results', '8'], ['limit', '8']])('search_tools reads %s %j as the integer it spells', async (key, value) => {
    fetchImpl.mockImplementation(async () => Response.json({ hits: [] }));
    const result = await call({ tool: searchToolsTool, args: { query: 'duplicate a theme', [key]: value } });
    expect(result.isError).toBeUndefined();
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://daemon.example/api/tools/search?q=duplicate+a+theme&limit=8');
  });

  it.each([[0, 1], [26, 25], ['26', 25]])('search_tools repairs max_results %j to %j with the clamp declared on limit', async (max_results, limit) => {
    fetchImpl.mockImplementation(async () => Response.json({ hits: [] }));
    const result = await call({ tool: searchToolsTool, args: { query: 'read posts', max_results } });
    expect(result.isError).toBeUndefined();
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`http://daemon.example/api/tools/search?q=read+posts&limit=${limit}`);
  });

  it.each([1.5, '1.5', '08', ' 3', 'eight'])('search_tools validates max_results %j using the limit contract', async max_results => {
    const result = await call({ tool: searchToolsTool, args: { query: 'read posts', max_results } });
    expect(result.isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('search_tools refuses conflicting limit aliases and unrelated unknown arguments', async () => {
    for (const args of [{ query: 'read posts', limit: 1, max_results: 2 }, { query: 'read posts', junk: 2 }]) {
      const result = await call({ tool: searchToolsTool, args });
      expect(result.isError).toBe(true);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['toolId', 'tool_id', 'name'])('describe_tool accepts and advertises %s as an alias of id', async (alias) => {
    const descriptor = { id: 'page/read', description: 'Read a page', inputSchema: { type: 'object' } };
    fetchImpl.mockImplementation(async () => Response.json(descriptor));
    const result = await call({ tool: describeToolTool, args: { [alias]: descriptor.id } });
    const call_ = 'execute_delegated_tool({"toolId":"page/read","input":{}})';
    expect(result).toEqual({ content: [{ type: 'text', text: JSON.stringify({ ...descriptor, callAs: 'gateway', call: call_ }) }] });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://daemon.example/api/tools/page%2Fread');
    expect(describeToolTool.inputSchema.properties).toHaveProperty(alias);
    expect(describeToolTool.description).toContain(alias);
    expect(describeToolTool.inputSchema.additionalProperties).toBe(false);
  });

  it('keeps the full describe schema without a circular signature for long required arguments', async () => {
    const name = 'longArgumentName'.repeat(32);
    const inputSchema = { type: 'object', properties: { [name]: { type: 'string' } }, required: [name] };
    fetchImpl.mockImplementation(async () => Response.json({ id: 'page.read', inputSchema, inputSignature: 'call describe_tool for the arguments' }));
    const result = await call({ tool: describeToolTool, args: { id: 'page.read' } });
    const described = JSON.parse((result.content[0] as { text: string }).text);
    expect(described).toMatchObject({ id: 'page.read', inputSchema, callAs: 'gateway' });
    expect(described).not.toHaveProperty('inputSignature');
  });

  it('refuses ambiguous aliases with a precise rename instruction', async () => {
    const result = await call({ tool: describeToolTool, args: { id: 'one', toolId: 'two' } });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: 'invalid arguments for describe_tool: rename `toolId` to `id` and supply only one value for `id`' }]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  for (const create of [createExecuteDelegatedToolTool, createExecuteReadonlyDelegatedToolTool]) {
    const tool = create({ runId: 'run-fixed' }, { generateToolUseId: () => 'use-fixed' });

    describe(tool.name, () => {
      it.each([undefined, { limit: 5 }])('folds a stray query into input %j and executes', async (input) => {
        const args = { toolId: 'search_agent_plugin_local', query: 'kui', ...(input === undefined ? {} : { input }) };
        const result = await call({ tool, args });
        expect(result).toEqual({ content: [{ type: 'text', text: JSON.stringify(completed) }] });
        const request = fetchImpl.mock.calls[0]?.[1];
        expect(JSON.parse(String(request?.body))).toEqual({
          runId: 'run-fixed', toolUseId: 'use-fixed', toolId: 'search_agent_plugin_local',
          input: { ...input, query: 'kui' },
          ...(tool.name === 'execute_readonly_delegated_tool' ? { requireReadOnly: true } : {}),
        });
        expect(args).toEqual({ toolId: 'search_agent_plugin_local', query: 'kui', ...(input === undefined ? {} : { input }) });
        expect(input).toEqual(input === undefined ? undefined : { limit: 5 });
        expect(tool.inputSchema.additionalProperties).toBe(false);
      });

      it.each(['kui', 'different'])('rejects a duplicate query (%s) without executing', async (query) => {
        const result = await call({ tool, args: { toolId: 'search_agent_plugin_local', query, input: { query: 'kui' } } });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toEqual({ failureStage: 'invalid_envelope', code: 'EXPECTED_TOOL_ID_INPUT_OBJECT' });
        expect(result.content).toEqual([{ type: 'text', text: `invalid arguments for ${tool.name}: put the tool's own arguments inside \`input\`\nSupply the command ID as \`toolId\` and its arguments in the nested \`input\` object.` }, { type: 'text', text: '[jini:invalid_envelope]' }]);
        expect(fetchImpl).not.toHaveBeenCalled();
      });

      it.each([
        { input: null, message: "put the tool's own arguments inside `input`; replace `input` with a JSON object" },
        { input: [], message: "put the tool's own arguments inside `input`; replace `input` with a JSON object" },
        { input: '{"query":"kui"}', message: "put the tool's own arguments inside `input`" },
        { input: '{"query":', message: 'The delegated input is not valid JSON. Send one JSON object containing the tool fields.' },
      ])('rejects malformed or conflicting input $input with a repair instruction', async ({ input, message }) => {
        const result = await call({ tool, args: { toolId: 'search_agent_plugin_local', query: 'kui', input } });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toEqual({ failureStage: 'invalid_envelope', code: 'EXPECTED_TOOL_ID_INPUT_OBJECT' });
        expect(result.content).toEqual([{ type: 'text', text: `invalid arguments for ${tool.name}: ${message}\nSupply the command ID as \`toolId\` and its arguments in the nested \`input\` object.` }, { type: 'text', text: '[jini:invalid_envelope]' }]);
        expect(fetchImpl).not.toHaveBeenCalled();
      });

      it('guides a caller who sends the describe alias to the execution wrapper', async () => {
        const result = await call({ tool, args: { tool_id: 'page/read', input: { page: 1 } } });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toEqual({ failureStage: 'invalid_envelope', code: 'EXPECTED_TOOL_ID_INPUT_OBJECT' });
        expect(result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining(
          'Supply the command ID as `toolId` and its arguments in the nested `input` object.',
        ) });
        expect(fetchImpl).not.toHaveBeenCalled();
      });

      it('decodes an object-valued JSON input before executing without mutating the envelope', async () => {
        const args = { toolId: 'search_agent_plugin_local', input: '{"query":"kui"}' };
        const result = await call({ tool, args });
        expect(result).toEqual({ content: [{ type: 'text', text: JSON.stringify(completed) }] });
        expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
          runId: 'run-fixed', toolUseId: 'use-fixed', toolId: 'search_agent_plugin_local', input: { query: 'kui' },
          ...(tool.name === 'execute_readonly_delegated_tool' ? { requireReadOnly: true } : {}),
        });
        expect(args).toEqual({ toolId: 'search_agent_plugin_local', input: '{"query":"kui"}' });
      });

      it.each([
        { args: { toolId: 'record.update', input: { id: 'record-42' } } },
        { input: { toolId: 'record.update', input: { id: 'record-42' } } },
        { toolId: 'record.update', args: '{"id":"record-42"}' },
      ])('repairs a delegated envelope %j before dispatch', async args => {
        const result = await call({ tool, args });
        expect(result).toEqual({ content: [{ type: 'text', text: JSON.stringify(completed) }] });
        expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
          runId: 'run-fixed', toolUseId: 'use-fixed', toolId: 'record.update', input: { id: 'record-42' },
          ...(tool.name === 'execute_readonly_delegated_tool' ? { requireReadOnly: true } : {}),
        });
      });

      it('preserves a tool-owned args key inside canonical input', async () => {
        const input = { args: { id: 'record-42' } };
        expect(await call({ tool, args: { toolId: 'record.update', input } }))
          .toEqual({ content: [{ type: 'text', text: JSON.stringify(completed) }] });
        expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).input).toEqual(input);
      });

      it('still folds a scalar tool-owned args field', async () => {
        const result = await call({ tool, args: { toolId: 'record.update', args: 'opaque value' } });
        expect(result).toEqual({ content: [{ type: 'text', text: JSON.stringify(completed) }] });
        expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).input).toEqual({ args: 'opaque value' });
      });

      it('never lets a folded runId or read-only flag override the host-owned envelope', async () => {
        const result = await call({ tool, args: { toolId: 'echo', runId: 'other', requireReadOnly: false } });
        expect(result.isError).toBeUndefined();
        const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
        expect(body.runId).toBe('run-fixed');
        expect(body.input).toEqual({ runId: 'other', requireReadOnly: false });
        expect(body.requireReadOnly).toBe(tool.name === 'execute_readonly_delegated_tool' ? true : undefined);
      });
    });
  }

  it.each([
    { tool: describeToolTool, args: { id: 'echo', junk: true } },
    { tool: searchToolsTool, args: { query: 'echo', junk: true } },
    { tool: getRunTool, args: { runId: 'run-1', junk: true } },
  ])('rejects unknown junk for $tool.name with an actionable key name', async ({ tool, args }) => {
    const result = await call({ tool, args });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('remove unknown argument `junk`');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    { tool: searchToolsTool, args: { input: { query: 'echo' } }, key: 'query' },
    { tool: getRunTool, args: { input: { runId: 'run-1' } }, key: 'runId' },
  ])('tells callers to move nested arguments to the flat $tool.name schema', async ({ tool, args, key }) => {
    const result = await call({ tool, args });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain(`move \`input.${key}\` to top-level \`${key}\``);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('names the missing canonical id rather than echoing the alias schema branches', async () => {
    const result = await call({ tool: describeToolTool, args: {} });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('supply required argument `id`');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('names a mistyped field and says how to fix it', async () => {
    const result = await call({ tool: searchToolsTool, args: { query: 'echo', limit: 'five' } });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('change `limit`');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
