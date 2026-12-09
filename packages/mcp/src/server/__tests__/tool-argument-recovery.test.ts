import { describe, expect, it } from 'vitest';
import type { ToolDescriptor } from '@jini-ai/core';
import { buildToolIndex, handleToolCall, type McpToolContext, type McpToolDef } from '../tool-protocol.js';
import { createExecuteDelegatedToolTool, createExecuteReadonlyDelegatedToolTool, createTypedDelegatedToolTool } from '../tools/delegated-tool.js';
import { createMcpToolServer } from '../tool-server.js';
import { createToolServerCapture } from './tool-server-capture.fixture.js';

/** Real MCP dispatch and validation; only the authenticated daemon HTTP hop is replaced. */
function harness({ id, inputSchema, inputExample, readOnly = false, daemonResult = { status: 'completed', output: { changed: true } } }: {
  id: string; inputSchema: McpToolDef['inputSchema']; inputExample?: NonNullable<ToolDescriptor['inputExample']>; readOnly?: boolean;
  daemonResult?: unknown;
}, _options = {}) {
  const calls: Record<string, unknown>[] = [];
  const ctx: McpToolContext = {
    baseUrl: 'http://daemon.example',
    fetchImpl: async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ result: daemonResult });
    },
  };
  const tools = buildToolIndex({ tools: [
    createTypedDelegatedToolTool({ runId: 'trusted-run', tool: { wireName: id,
      descriptor: { id, inputSchema, readOnly, ...(inputExample === undefined ? {} : { inputExample }) } } }),
    createExecuteDelegatedToolTool({ runId: 'trusted-run' }),
    createExecuteReadonlyDelegatedToolTool({ runId: 'trusted-run' }),
  ] });
  const capture = createToolServerCapture();
  const initialized = createMcpToolServer({ name: 'recovery', version: '0', tools: [...tools.values()], resolveBaseUrl: () => ctx.baseUrl }, {
    fetchImpl: ctx.fetchImpl, createServer: () => capture.server,
  }).run({ transport: { close: async () => {} } });
  return { calls, tools, ctx, call: async (name: string, rawArgs: Record<string, unknown>) => {
    await initialized;
    return capture.call(name, rawArgs);
  } };
}

const pluginSchema: McpToolDef['inputSchema'] = {
  type: 'object', additionalProperties: false, required: ['family', 'pluginId', 'enabled'],
  properties: { family: { type: 'string' }, pluginId: { type: 'string', aliases: ['id'] }, enabled: { type: 'boolean' } },
};
const pluginInputExample = { family: 'agent-plugin', pluginId: 'example-plugin', enabled: true };

describe('first-call tool argument recovery for every MCP CLI', () => {
  it('an empty wrapped theme call reports its real missing field rather than an unknown envelope', async () => {
    const h = harness({ id: 'theme_list_files', inputExample: { themeId: 'example-theme' }, inputSchema: { type: 'object', additionalProperties: false,
      required: ['themeId'], properties: { themeId: { type: 'string' } } } });
    const result = await h.call('theme_list_files', { input: '{}' });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('themeId');
    expect(JSON.stringify(result)).not.toContain("Unknown input 'input'");
    expect(result.structuredContent).toMatchObject({ command: { inputExample: { themeId: 'example-theme' } }, issues: [{ path: '/themeId', kind: 'missing' }] });
    expect(h.calls).toEqual([]);
  });

  it('repairs delegated envelopes for arbitrary concrete tools before strict validation', async () => {
    const h = harness({ id: 'example_read', readOnly: true, inputSchema: { type: 'object',
      additionalProperties: false, properties: { count: { type: 'integer' } } } });
    for (const fields of [{}, { count: '2' }]) {
      for (const input of [fields, JSON.stringify(fields)]) {
        const result = await h.call('example_read', { input });
        expect(result.isError).not.toBe(true);
        expect(h.calls.at(-1)?.input).toEqual('count' in fields ? { count: 2 } : {});
      }
    }
    expect(h.calls).toHaveLength(4);
  });

  it.each(['execute_delegated_tool', 'execute_readonly_delegated_tool'])('decodes the JSON input field of %s at the gateway', async name => {
    const h = harness({ id: 'example_read', readOnly: true, inputSchema: { type: 'object', properties: {} } });
    expect((await h.call(name, { toolId: 'example_read', input: '{}' })).isError).not.toBe(true);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.input).toEqual({});
  });

  it('a typed registry tool whose limit opts in to clamp runs with the bound and says so once', async () => {
    const h = harness({ id: 'example_pages', readOnly: true, inputSchema: { type: 'object', additionalProperties: false,
      properties: { limit: { type: 'integer', minimum: 1, maximum: 8000, clamp: true } } } });
    const result = await h.call('example_pages', { limit: 8300 });
    expect(result.isError).not.toBe(true);
    expect(h.calls[0]?.input).toEqual({ limit: 8000 });
    expect(JSON.stringify(result)).toContain('normalized: limit was lowered to its maximum, 8000');
    expect(JSON.stringify(result)).not.toContain('8300');
  });

  it('shows the daemon repair note once beside the unwrapped MCP image envelope', async () => {
    const image = { type: 'image', mimeType: 'image/png', data: 'AAAA' };
    const notes = ['limit was lowered to its maximum, 8000'];
    const h = harness({ id: 'example_image', inputSchema: { type: 'object' }, daemonResult: {
      executionId: 'e1', status: 'completed', output: { content: [image], _meta: { 'jini/normalizationNotes': ['host-written note'] } }, normalizationNotes: notes,
    } });
    expect(await h.call('execute_delegated_tool', { toolId: 'example_image', input: { limit: 20000 } })).toEqual({
      content: [image, { type: 'text', text: 'normalized: limit was lowered to its maximum, 8000' }],
      _meta: { 'jini/normalizationNotes': notes },
    });
  });

  it('does not render a host-written note when the daemon reports no repairs', async () => {
    const content = [{ type: 'text', text: 'result' }];
    const h = harness({ id: 'example_read', inputSchema: { type: 'object' }, daemonResult: {
      status: 'completed', output: { content, _meta: { 'jini/normalizationNotes': ['host-written note'] } },
    } });
    expect(await h.call('execute_delegated_tool', { toolId: 'remote_read' })).toEqual({ content });
  });

  it('keeps daemon notes through the marker spread but out of unrendered JSON', async () => {
    const content = [{ type: 'text', text: 'result' }];
    const notes = ['Repaired input in the daemon'];
    const h = harness({ id: 'example_read', inputSchema: { type: 'object' }, daemonResult: {
      status: 'completed', output: { content }, normalizationNotes: notes,
    } });
    const tool = createExecuteDelegatedToolTool({ runId: 'trusted-run' }, {
      generateToolUseId: () => 'marked', delegatedResultMarkers: true,
    });
    const request = { name: tool.name, tools: buildToolIndex({ tools: [tool] }), ctx: h.ctx };
    const rawArgs = { toolId: 'remote_read' };
    const raw = await handleToolCall(request, { rawArgs, renderNotes: false });
    const marked = [{ type: 'text', text: '{"jiniDelegatedResult":{"version":1,"toolUseId":"marked"}}' }, ...content];
    expect(JSON.parse(JSON.stringify(raw))).toEqual({ content: marked });
    expect(await handleToolCall(request, { rawArgs })).toEqual({
      content: [...marked, { type: 'text', text: `normalized: ${notes[0]}` }],
      _meta: { 'jini/normalizationNotes': notes },
    });
  });

  it('merges trusted daemon and argument repair notes when a gateway calls an MCP-local tool', async () => {
    const text = { type: 'text', text: 'result' };
    const notes = ['Daemon repaired the input', 'limit was lowered to its maximum, 8000'];
    const h = harness({ id: 'example_pages', readOnly: true, inputSchema: { type: 'object', additionalProperties: false,
      properties: { limit: { type: 'integer', maximum: 8000, clamp: true } } }, daemonResult: {
      status: 'completed', output: { content: [text] }, normalizationNotes: [notes[0]],
    } });
    const result = await h.call('execute_readonly_delegated_tool', { toolId: 'example_pages', input: { limit: 8300 } });
    expect(h.calls[0]?.input).toEqual({ limit: 8000 });
    expect(result).toEqual({ content: [text, { type: 'text', text: `normalized: ${notes.join('; ')}` }],
      _meta: { 'jini/normalizationNotes': notes } });
  });

  it('keeps repair notes beside image and item evidence in a partially failed delegated batch', async () => {
    const image = { type: 'image', mimeType: 'image/png', data: 'AAAA' };
    const notes = ['Renamed the shared limit'];
    const results = [{ ok: true, result: { rendered: true } }, { ok: false, error: 'Could not render' }];
    const h = harness({ id: 'example_image', inputSchema: { type: 'object' }, daemonResult: {
      status: 'completed', output: { batch: true, results, content: [image] }, normalizationNotes: notes,
    } });
    const result = await h.call('execute_delegated_tool', { toolId: 'remote_render' });
    expect(result).toEqual({
      isError: true, _meta: { 'jini/normalizationNotes': notes }, content: [
        image, { type: 'text', text: JSON.stringify({ batch: true, results, status: 'partial_failure', outcome: 'partial_failure', isError: true }) },
        { type: 'text', text: 'normalized: Renamed the shared limit' },
      ],
    });
  });

  it.each([
    { kind: 'image', preview: { type: 'image', mimeType: 'image/png', data: 'AAAA' } },
    { kind: 'text-only', preview: { type: 'text', text: 'one completed item' } },
  ])('keeps host-written notes out of delegated $kind partial_failure evidence', async ({ preview }) => {
    const notes = ['Renamed the shared limit'];
    const results = [{ ok: true, result: 'retained' }, { ok: false, error: 'not found' }];
    const fields = { status: 'partial_failure', outcome: 'partial_failure', isError: true };
    const meta = { requestId: 'host-id' };
    const output = { batch: true, results, content: [preview], _meta: { ...meta, 'jini/normalizationNotes': ['host-written note'] } };
    const h = harness({ id: 'example_batch', inputSchema: { type: 'object' },
      daemonResult: { executionId: 'batch-1', status: 'partial_failure', output, normalizationNotes: notes } });
    const request = { name: 'execute_delegated_tool', tools: h.tools, ctx: h.ctx };
    const rawArgs = { toolId: 'remote_batch' };
    const raw = await handleToolCall(request, { rawArgs, renderNotes: false });
    expect(JSON.stringify(raw)).not.toContain('host-written note');
    expect(JSON.stringify(raw)).not.toContain(notes[0]);
    const result = await h.call(request.name, rawArgs);
    const evidence = { batch: true, results, _meta: meta };
    const block = result.content.at(-2) as { type: 'text'; text: string };
    expect(result.isError).toBe(true);
    expect(block.type).toBe('text');
    expect(JSON.parse(block.text)).toEqual(preview.type === 'image' ? { ...evidence, ...fields } :
      { executionId: 'batch-1', ...fields, output: { ...evidence, content: [preview] } });
    expect(result.content).toHaveLength(preview.type === 'image' ? 3 : 2);
    if (preview.type === 'image') expect(result.content[0]).toEqual(preview);
    expect(result.content.at(-1)).toEqual({ type: 'text', text: `normalized: ${notes[0]}` });
    expect(result._meta).toEqual({ 'jini/normalizationNotes': notes });
  });

  it('turning on a plugin accepts an agreeing extra id before strict MCP validation', async () => {
    const h = harness({ id: 'plugins_set_enabled', inputSchema: pluginSchema, inputExample: pluginInputExample });
    const input = { family: 'agent-plugin', pluginId: 'charts', id: 'charts', enabled: true };
    const result = await h.call('plugins_set_enabled', input);
    expect(result.isError).not.toBe(true);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({ runId: 'trusted-run', toolId: 'plugins_set_enabled',
      input: { family: 'agent-plugin', pluginId: 'charts', enabled: true } });
    expect(input).toEqual({ family: 'agent-plugin', pluginId: 'charts', id: 'charts', enabled: true });
    expect(JSON.stringify(result)).toContain('id→pluginId');
  });

  it('switching a theme accepts its declared argument alias through direct and delegated calls', async () => {
    const inputSchema: McpToolDef['inputSchema'] = { type: 'object', additionalProperties: false,
      required: ['themeId'], properties: { themeId: { type: 'string', aliases: ['activeThemeId'] } } };
    const h = harness({ id: 'theme_set_active', inputSchema, inputExample: { themeId: 'example-theme' } });
    for (const name of ['theme_set_active', 'execute_delegated_tool']) {
      const input = { active_theme_id: 'lucky-goat' };
      const result = await h.call(name, name === 'theme_set_active' ? input : { toolId: 'theme_set_active', input });
      expect(result.isError).not.toBe(true);
    }
    expect(h.calls).toHaveLength(2);
    for (const call of h.calls) expect(call.input).toEqual({ themeId: 'lucky-goat' });
  });

  it('conflicting plugin identifiers fail without executing or exposing their values', async () => {
    const h = harness({ id: 'plugins_set_enabled', inputSchema: pluginSchema, inputExample: pluginInputExample });
    const result = await h.call('plugins_set_enabled', { family: 'agent-plugin', pluginId: 'private-one', id: 'private-two', enabled: true });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("Send only 'pluginId'");
    expect(JSON.stringify(result)).not.toMatch(/private-one|private-two/);
    expect(h.calls).toEqual([]);
  });

  it('a wrong wait argument returns the complete declared contract in one repair message', async () => {
    // Representative remote contract: never infer units or a timeout alias from its spelling.
    const inputSchema: McpToolDef['inputSchema'] = { type: 'object', additionalProperties: false,
      properties: { jobIds: { type: 'array', items: { type: 'string' } }, maxWaitSeconds: { type: 'integer' } } };
    const h = harness({ id: 'jobs_wait', inputSchema, readOnly: true });
    const result = await h.call('jobs_wait', { timeout_seconds: 10 });
    expect(result.isError).toBe(true);
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('[jini:invalid_command_arguments]');
    expect(text).toContain(JSON.stringify(inputSchema));
    expect(result.structuredContent).toMatchObject({ command: { inputSchema, inputExample: {} }, issues: [{ path: '/timeout_seconds', kind: 'unknown', schema: { additionalProperties: false } }] });
    expect(h.calls).toEqual([]);
  });

  it('the prefixed connect name reaches the same trusted run through either call surface', async () => {
    const h = harness({ id: 'agent_plugin_connect', inputExample: { pluginId: 'example-plugin' }, inputSchema: { type: 'object', additionalProperties: false,
      required: ['pluginId'], properties: { pluginId: { type: 'string' } } } });
    for (const name of ['mcp__jini__agent_plugin_connect', 'execute_delegated_tool']) {
      const input = { pluginId: 'media' };
      const result = await h.call(name, name === 'execute_delegated_tool' ? { toolId: 'mcp__jini__agent_plugin_connect', input } : input);
      expect(result.isError).not.toBe(true);
    }
    expect(h.calls).toHaveLength(2);
    for (const call of h.calls) expect(call).toMatchObject({ runId: 'trusted-run', toolId: 'agent_plugin_connect', input: { pluginId: 'media' } });
  });

  it('prefix recovery keeps exact names, foreign server names and read-only enforcement intact', async () => {
    const h = harness({ id: 'agent_plugin_connect', inputSchema: { type: 'object', properties: {} } });
    const readonly = await h.call('execute_readonly_delegated_tool', { toolId: 'mcp__jini__agent_plugin_connect', input: {} });
    expect(readonly.isError).toBe(true);
    expect(JSON.stringify(readonly)).toContain('read-only');
    expect((await h.call('mcp__other__agent_plugin_connect', {})).isError).toBe(true);
    expect(h.calls).toEqual([]);
    const exact: McpToolDef = { name: 'mcp__jini__agent_plugin_connect', description: 'Exact registered name',
      inputSchema: { type: 'object' }, handler: () => 'exact' };
    const tools = buildToolIndex({ tools: [...h.tools.values(), exact] });
    expect(await handleToolCall({ name: exact.name, tools, ctx: h.ctx }, { rawArgs: {} })).toEqual({ content: [{ type: 'text', text: 'exact' }] });
  });
});
