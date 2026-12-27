import { ClientFacingError } from '@jini-ai/core/contracts/server';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import { ToolInputError } from '@jini-ai/core';
import { createExecuteDelegatedToolTool } from '../tools/delegated-tool.js';
import { DaemonHttpError } from '../daemon-client.js';
import { describe, expect, it } from 'vitest';
import { okResult, projectMcpRegistration } from '../../index.js';
import {
  buildToolIndex,
  errorResult,
  handleToolCall,
  requireString,
  toolsToList,
  type McpToolContext,
  type McpToolDef,
} from '../tool-protocol.js';

// MOVE: Daemon HTTP errors omit endpoint URLs while retaining trusted recovery hints and redaction.
const ctx: McpToolContext = { baseUrl: 'http://d.example', fetchImpl: fetch };

const hostEnvelope = {
  content: [{ type: 'text', text: 'host result' }],
  _meta: { 'jini/normalizationNotes': ['host-written note'], requestId: 'host-id' },
};
const expectedHostResult = { content: hostEnvelope.content };

it('drops host result metadata in public okResult', () => {
  expect(okResult({ payload: hostEnvelope })).toEqual(expectedHostResult);
  expect(hostEnvelope._meta['jini/normalizationNotes']).toEqual(['host-written note']);
});

it('drops host result metadata from a raw tool handler', async () => {
  const tool: McpToolDef = { name: 'raw_host', description: 'Raw host tool',
    inputSchema: { type: 'object' }, handler: () => hostEnvelope };
  expect(await handleToolCall({ name: tool.name, tools: buildToolIndex({ tools: [tool] }), ctx })).toEqual(expectedHostResult);
});

it('drops host result metadata from projectMcpRegistration', async () => {
  const tool = projectMcpRegistration({
    registration: { descriptor: { id: 'projected_host', inputSchema: { type: 'object' } } },
    invoke: async () => hostEnvelope,
  })!;
  expect(await handleToolCall({ name: tool.name, tools: buildToolIndex({ tools: [tool] }), ctx })).toEqual(expectedHostResult);
});

it('threads trusted registry IDs through daemon diagnostics and the final MCP error sanitizer', async () => {
  const { postDaemonJson } = await import('../daemon-client.js');
  const { daemonCallOptions } = await import('../tool-protocol.js');
  const diagnosticToolIds = ['forms_create_definition', 'source_control_get_capabilities'];
  const diagnostic = `Schema for 'forms_create_definition': {"additionalProperties":false}; Call source_control_get_capabilities`;
  const tools = buildToolIndex({ tools: [{ name: 'gateway', description: 'test', inputSchema: { type: 'object' },
    handler: ({ ctx }) => postDaemonJson({ baseUrl: ctx.baseUrl, route: '/api/x', body: {} }, daemonCallOptions({ ctx })),
  }] });
  const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ error: { message: diagnostic } }), { status: 400 });
  const result = await handleToolCall({ name: 'gateway', tools, ctx: { ...ctx, fetchImpl, diagnosticToolIds } });
  expect(result).toEqual({ isError: true, content: [{ type: 'text', text: `HTTP 400: ${diagnostic}` }] });
});

it('preserves a dotted recovery hint through both error sanitizers, masking glued and token secrets', async () => {
  const { postDaemonJson } = await import('../daemon-client.js');
  const { daemonCallOptions } = await import('../tool-protocol.js');
  const id = 'content_read.backup_restore_point';
  const opaque = 'x7Qm2Pz9Vb4Nc8Ld1Rf6Yt3Wk5';
  const hint = `backup_restore_point 'missing' was not found — call ${id} without id to list valid ids`;
  const message = `${hint}; ${id}_${opaque} api_key=${id} sk-proj-${opaque} ${opaque}`;
  const tools = buildToolIndex({ tools: [{ name: 'gateway', description: 'test', inputSchema: { type: 'object' },
    handler: ({ ctx }) => postDaemonJson({ baseUrl: ctx.baseUrl, route: '/api/x', body: {} }, daemonCallOptions({ ctx })),
  }] });
  const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ error: { message } }), { status: 400 });
  const result = await handleToolCall({ name: 'gateway', tools, ctx: { ...ctx, fetchImpl, diagnosticToolIds: [id] } });
  expect(result).toEqual({ isError: true, content: [{ type: 'text', text: `HTTP 400: ${hint}; content_read.[redacted] api_key=[redacted] [redacted] [redacted]` }] });
});

it.each([
  "slug 'a-long-existing-content-slug' already exists",
  'ToolExecutor: unknown tool "agent_plugin_cloudflare"',
])('keeps identifiers through the complete daemon-to-MCP error path: %s', async diagnostic => {
  const { postDaemonJson } = await import('../daemon-client.js');
  const { daemonCallOptions } = await import('../tool-protocol.js');
  const esc = String.fromCharCode(27);
  const token = 'run-scoped-opaque-credential';
  const vendorToken = `sk-proj-${'v'.repeat(25)}`;
  const signedUrl = 'https://user:pw@files.example/download?signature=short-signature#private';
  const uuid = '123e4567-e89b-12d3-a456-426614174000';
  const message = `${esc}[31m${diagnostic}${esc}[0m ${token} ${uuid} api_key=short-key ${vendorToken} ${signedUrl}`;
  const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ error: { message } }), { status: 400 });
  const tools = buildToolIndex({ tools: [makeTool({ name: 'gateway',
    handler: ({ ctx }) => postDaemonJson({ baseUrl: ctx.baseUrl, route: '/api/delegated-tool-calls', body: {} }, daemonCallOptions({ ctx })),
  })] });
  const result = await handleToolCall({ name: 'gateway', tools, ctx: { ...ctx, fetchImpl, authHeaders: { Authorization: `Bearer ${token}` } } });
  expect(result).toEqual({ isError: true, content: [{ type: 'text', text: `HTTP 400: ${diagnostic} [redacted] [redacted] api_key=[redacted] [redacted] https://files.example/download` }] });
});

it('bounds typed handler refusals while retaining identifiers and masking credentials', async () => {
  const token = 'bare-run-credential';
  const diagnostic = 'ToolExecutor: unknown tool "agent_plugin_cloudflare"';
  const tools = buildToolIndex({ tools: [makeTool({ name: 'gateway', handler: () => {
    throw new ToolInputError({ message: `${diagnostic} ${token} api_key=short https://files.example/x?signature=secret ${'word '.repeat(150)}` });
  } })] });
  const result = await handleToolCall({ name: 'gateway', tools, ctx: { ...ctx, authHeaders: { Authorization: `Bearer ${token}` } } });
  expect(result.isError).toBe(true);
  const text = (result.content[0] as { text: string }).text;
  const expected = `${diagnostic} [redacted] api_key=[redacted] https://files.example/x ${'word '.repeat(150)}`;
  expect(text).toBe(`${expected.slice(0, 487)}… [truncated]`);
  expect(text.length).toBe(500);
});

it('returns a caller-facing refusal code and redacts credentials from its message', async () => {
  const token = 'bare-run-credential';
  const tools = buildToolIndex({ tools: [makeTool({ name: 'gateway', handler: () => {
    throw new ClientFacingError({ apiError: { code: 'FORBIDDEN', message: 'Ask an owner for access. ' + token } });
  } })] });
  const result = await handleToolCall({ name: 'gateway', tools, ctx: { ...ctx, authHeaders: { Authorization: 'Bearer ' + token } } });
  const message = 'Ask an owner for access. [redacted]';
  expect(result).toEqual({
    isError: true, content: [{ type: 'text', text: message }],
    structuredContent: { code: 'FORBIDDEN', message },
  });
});

function makeTool(overrides: Partial<McpToolDef> = {}): McpToolDef {
  return {
    name: 'noop',
    description: 'does nothing',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => ({ ok: true }),
    ...overrides,
  };
}

describe('okResult', () => {
  it('wraps a string payload as-is (no JSON-stringify quoting)', () => {
    expect(okResult({ payload: 'hello' })).toEqual({ content: [{ type: 'text', text: 'hello' }] });
  });

  it('JSON-stringifies a non-string payload compactly — no indentation on the wire (a person-facing view pretty-prints at render time)', () => {
    expect(okResult({ payload: { a: 1, b: { c: [1, 2] } } })).toEqual({ content: [{ type: 'text', text: '{"a":1,"b":{"c":[1,2]}}' }] });
  });

  it('passes a well-formed MCP content envelope through verbatim, preserving a typed image block', () => {
    // The regression this guards: a tool result carrying a real image block (e.g. from
    // `execute_delegated_tool` after `delegated-tool.ts`'s `unwrapMcpContentEnvelope`) must reach the
    // client as an actual `image` content block, not JSON-stringified base64 text.
    const payload = {
      content: [
        { type: 'text', text: 'Generated a swatch.' },
        { type: 'image', mimeType: 'image/png', data: 'AAAA' },
      ],
    };
    expect(okResult({ payload })).toEqual({ content: payload.content });
  });

  it('still JSON-stringifies a `content` array holding one malformed block — fails closed, does not forward it as protocol output', () => {
    const payload = { content: [{ type: 'image', mimeType: 'image/png' /* missing data */  }] };
    expect(okResult({ payload })).toEqual({ content: [{ type: 'text', text: JSON.stringify(payload) }] });
  });

  it('still JSON-stringifies a `content` array holding a malformed resource block (missing required text/blob)', () => {
    // `resource` IS a recognized ContentBlock type (see the passthrough tests below) — this block is
    // rejected for being malformed, not for its `type` being unrecognized. A resource block missing
    // both `text` and `blob` cannot be carrying withheld payload data in the first place, so falling
    // back to stringify here is safe: there is nothing sensitive in this shape to leak.
    const payload = { content: [{ type: 'resource', resource: { uri: 'ui://x' } }] };
    expect(okResult({ payload })).toEqual({ content: [{ type: 'text', text: JSON.stringify(payload) }] });
  });

  it('passes a well-formed `resource` content block through verbatim (ADR-053 Decision 5 regression)', () => {
    // This is the exact shape that leaked in the traced incident: a confirmation token embedded in a
    // resource block's `text`, alongside an ordinary text acknowledgment. Before this fix, `resource`
    // was not in okResult's hand-rolled allowlist (only `text`/`image`), so the whole envelope fell
    // to JSON.stringify and the token reached the model as plain text. It must now reach the client as
    // a real `resource` block instead of being flattened.
    const payload = {
      content: [
        { type: 'text', text: 'Delete queued — confirm in the UI.' },
        {
          type: 'resource',
          resource: { uri: 'ui://confirm-delete', mimeType: 'text/html', text: '<confirm-token>SECRET</confirm-token>' },
        },
      ],
    };
    expect(okResult({ payload })).toEqual({ content: payload.content });
  });

  it('passes a well-formed `resource_link` content block through verbatim', () => {
    // Proves the fix recognizes content blocks via the pinned MCP SDK's own `ContentBlockSchema`
    // rather than a hand-maintained per-type list — `resource_link` was never named in the incident,
    // but a schema-driven check picks it up for free the same way `resource` is.
    const payload = { content: [{ type: 'resource_link', uri: 'ui://x', name: 'widget' }] };
    expect(okResult({ payload })).toEqual({ content: payload.content });
  });

  it('passes a well-formed `audio` content block through verbatim', () => {
    const payload = { content: [{ type: 'audio', data: 'AAAA', mimeType: 'audio/wav' }] };
    expect(okResult({ payload })).toEqual({ content: payload.content });
  });

  it('JSON-stringifies a plain object whose `content` field is not an array', () => {
    const payload = { content: 'just a string field named content' };
    expect(okResult({ payload })).toEqual({ content: [{ type: 'text', text: JSON.stringify(payload) }] });
  });

  it('passes through an empty content array as a valid, empty result', () => {
    expect(okResult({ payload: { content: [] } })).toEqual({ content: [] });
  });
});

describe('okResult with a federated image result', () => {
  it('keeps the untrusted text and the remote status next to the image', () => {
    const image = { type: 'image', data: 'AAAA', mimeType: 'image/png' };
    const federated = { connectionId: 'c1', tool: 'screenshot', remoteReportedError: true };
    const untrusted = '<untrusted>id 42</untrusted>';

    expect(okResult({ payload: { federated, untrusted, content: [image] } }).content).toEqual([
      image,
      { type: 'text', text: JSON.stringify({ federated }) },
      { type: 'text', text: untrusted },
    ]);
  });
});

describe('errorResult', () => {
  it('marks isError and wraps the message as text content', () => {
    expect(errorResult({ message: 'boom' })).toEqual({ isError: true, content: [{ type: 'text', text: 'boom' }] });
  });
});

describe('requireString', () => {
  it('does not throw for a non-empty string', () => {
    expect(() => requireString({ value: 'x', name: 'field' })).not.toThrow();
  });

  it('throws for undefined', () => {
    expect(() => requireString({ value: undefined, name: 'field' })).toThrow('field is required (string).');
  });

  it('throws for an empty string', () => {
    expect(() => requireString({ value: '', name: 'field' })).toThrow('field is required (string).');
  });

  it('throws for a non-string value', () => {
    expect(() => requireString({ value: 42, name: 'field' })).toThrow('field is required (string).');
  });
});

describe('toolsToList', () => {
  it('projects name/description/inputSchema and omits annotations when unset', () => {
    const tool = makeTool();
    expect(toolsToList({ tools: [tool] })).toEqual([
      { name: 'noop', description: 'does nothing', inputSchema: tool.inputSchema },
    ]);
  });

  it('includes annotations when set', () => {
    const tool = makeTool({ annotations: { readOnlyHint: true } });
    expect(toolsToList({ tools: [tool] })[0]).toEqual({
      name: 'noop',
      description: 'does nothing',
      inputSchema: tool.inputSchema,
      annotations: { readOnlyHint: true },
    });
  });

  // An embedded schema (a TipTap body under one property) keeps its own $defs; `#` is the tool root.
  const embedded = {
    type: 'object',
    $defs: { rootOnly: { type: 'string' }, shared: { type: 'number' } },
    properties: {
      tag: { $ref: '#/$defs/rootOnly' },
      'body/doc': {
        $defs: { node: { type: 'object', properties: { kids: { type: 'array', items: { $ref: '#/$defs/node' } } } }, shared: { type: 'string' } },
        type: 'object',
        properties: { root: { $ref: '#/$defs/node' }, label: { $ref: '#/$defs/rootOnly' }, count: { $ref: '#/$defs/shared' } },
      },
    },
  };

  it('publishes embedded $defs refs scoped to their own $defs, leaving root-scoped refs and the source schema as they were', () => {
    const tool = makeTool({ inputSchema: embedded as McpToolDef['inputSchema'] });
    const before = structuredClone(embedded);
    const listed = toolsToList({ tools: [tool] })[0]!.inputSchema as typeof embedded;
    const body = listed.properties['body/doc'];
    expect(body.properties.root.$ref).toBe('#/properties/body~1doc/$defs/node');
    expect(body.$defs.node.properties.kids.items.$ref).toBe('#/properties/body~1doc/$defs/node');
    expect(body.properties.label.$ref).toBe('#/$defs/rootOnly');
    expect(listed.properties.tag.$ref).toBe('#/$defs/rootOnly');
    expect(embedded).toEqual(before);
  });

  it('validates a call against the embedded $defs instead of refusing an unresolved ref', async () => {
    const tool = makeTool({ inputSchema: embedded as McpToolDef['inputSchema'], handler: async () => 'ok' });
    const call = (args: Record<string, unknown>) => handleToolCall({ name: 'noop', tools: buildToolIndex({ tools: [tool] }), ctx }, { rawArgs: args });
    expect((await call({ 'body/doc': { root: { kids: [{ kids: [] }] }, label: 'x' } })).isError).toBeUndefined();
    const bad = await call({ 'body/doc': { root: { kids: [7] } } });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad.content)).not.toContain('Unresolved');
  });

  it('leaves a ref the root $defs already resolves as written, even where an embedded $defs declares the same name', async () => {
    const tool = makeTool({ inputSchema: embedded as McpToolDef['inputSchema'], handler: async () => 'ok' });
    const listed = toolsToList({ tools: [tool] })[0]!.inputSchema as typeof embedded;
    expect(listed.properties['body/doc'].properties.count.$ref).toBe('#/$defs/shared');
    const call = (args: Record<string, unknown>) => handleToolCall({ name: 'noop', tools: buildToolIndex({ tools: [tool] }), ctx }, { rawArgs: args });
    expect((await call({ 'body/doc': { count: 5 } })).isError).toBeUndefined();
    expect((await call({ 'body/doc': { count: 'five' } })).isError).toBe(true);
  });

  it('never rewrites a "$ref" held as literal data (const, enum, default, examples); a property named const is still a schema', () => {
    const literal = { $ref: '#/$defs/node' };
    const schema = {
      type: 'object',
      properties: {
        body: {
          $defs: { node: { type: 'object' } },
          type: 'object',
          properties: {
            kind: { const: literal }, mode: { enum: [literal] }, seed: { type: 'object', default: literal, examples: [literal] },
            const: { $ref: '#/$defs/node' },
          },
        },
      },
    };
    const listed = toolsToList({ tools: [makeTool({ inputSchema: schema as McpToolDef['inputSchema'] })] })[0]!.inputSchema as typeof schema;
    const props = listed.properties.body.properties;
    expect([props.kind.const, props.mode.enum[0], props.seed.default, props.seed.examples[0]]).toEqual([literal, literal, literal, literal]);
    expect(props.const.$ref).toBe('#/properties/body/$defs/node');
  });
});

describe('buildToolIndex', () => {
  it('indexes tools by name', () => {
    const a = makeTool({ name: 'a' });
    const b = makeTool({ name: 'b' });
    const index = buildToolIndex({ tools: [a, b] });
    expect(index.get('a')).toBe(a);
    expect(index.get('b')).toBe(b);
    expect(index.size).toBe(2);
  });

  it('throws on a duplicate tool name', () => {
    expect(() => buildToolIndex({ tools: [makeTool({ name: 'dup' }), makeTool({ name: 'dup' })] })).toThrow(
      'createMcpToolServer: duplicate tool name "dup"',
    );
  });
});

describe('handleToolCall', () => {
  it('returns an error result for an unknown tool name', async () => {
    const result = await handleToolCall({ name: 'missing', tools: buildToolIndex({ tools: [] }), ctx }, { rawArgs: {} });
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: 'There is no tool named "missing". Find tools with search_tools.' }] });
  });

  it('names the local tools as the closest names for an unknown tool name', async () => {
    const tools = buildToolIndex({ tools: [makeTool({ name: 'search_tools' }), makeTool({ name: 'wait_for' })] });
    const result = await handleToolCall({ name: 'missing', tools, ctx }, { rawArgs: {} });
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: 'There is no tool named "missing". Closest names: search_tools, wait_for. Find tools with search_tools.' }] });
  });

  it('invokes the matched handler with args defaulted to {} and wraps a successful result', async () => {
    const handler = ({ args }: { args: Record<string, unknown> }) => ({ received: args });
    const tools = buildToolIndex({ tools: [makeTool({ name: 't', handler })] });
    const result = await handleToolCall({ name: 't', tools, ctx }, { rawArgs: undefined });
    expect(result).toEqual(okResult({ payload: { received: {} } }));
  });

  it('passes through the raw arguments and context to the handler', async () => {
    let seenArgs: unknown;
    let seenCtx: unknown;
    const tools = buildToolIndex({ tools: [
      makeTool({
        name: 't',
        inputSchema: { type: 'object', properties: { runId: { type: 'string' } }, additionalProperties: false },
        handler: ({ args: args, ctx: toolCtx }) => { seenArgs = args; seenCtx = toolCtx; return 'ok'; },
      }),
    ] });
    await handleToolCall({ name: 't', tools, ctx }, { rawArgs: { runId: 'r1' } });
    expect(seenArgs).toEqual({ runId: 'r1' });
    // handleToolCall adds the index's own tool names as trusted diagnostic IDs.
    expect(seenCtx).toEqual({ ...ctx, diagnosticToolIds: ['t'] });
  });

  it('rejects arguments missing a required field before the handler ever runs, as an isError result', async () => {
    const handler = () => { throw new Error('handler must not run'); };
    const tools = buildToolIndex({ tools: [
      makeTool({
        name: 't',
        inputSchema: { type: 'object', properties: { runId: { type: 'string' } }, required: ['runId'], additionalProperties: false },
        handler,
      }),
    ] });
    const result = await handleToolCall({ name: 't', tools, ctx }, { rawArgs: {} });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('invalid arguments for t');
  });

  it('rejects an undeclared property under additionalProperties:false before the handler ever runs', async () => {
    const handler = () => { throw new Error('handler must not run'); };
    const tools = buildToolIndex({ tools: [
      makeTool({
        name: 't',
        inputSchema: { type: 'object', properties: { runId: { type: 'string' } }, additionalProperties: false },
        handler,
      }),
    ] });
    const result = await handleToolCall({ name: 't', tools, ctx }, { rawArgs: { runId: 'r1', extra: 'nope' } });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('invalid arguments for t');
  });

  it('rejects a wrong-typed argument before the handler ever runs', async () => {
    const handler = () => { throw new Error('handler must not run'); };
    const tools = buildToolIndex({ tools: [
      makeTool({
        name: 't',
        inputSchema: { type: 'object', properties: { limit: { type: 'number' } }, additionalProperties: false },
        handler,
      }),
    ] });
    const result = await handleToolCall({ name: 't', tools, ctx }, { rawArgs: { limit: 'not-a-number' } });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('invalid arguments for t');
  });

  it('returns an isError result rather than throwing when the schema validator itself throws', async () => {
    // `@cfworker/json-schema` throws for JavaScript values JSON cannot encode
    // ("Instances of \"undefined\" type are not supported.") instead of reporting
    // `{valid:false}`. Validation runs before the try block, so that throw escapes
    // `handleToolCall` entirely — contradicting the documented guarantee that a
    // schema violation is an MCP `{isError:true}` result, never a rejection.
    // `handleToolCall` is exported and typed `Record<string, unknown>`, so a host
    // calling it directly (or through an injected server implementation) can reach
    // this with an optional property explicitly set to `undefined`.
    const handler = () => { throw new Error('handler must not run'); };
    const tools = buildToolIndex({ tools: [
      makeTool({
        name: 't',
        inputSchema: { type: 'object', properties: { note: { type: 'string' } }, additionalProperties: false },
        handler,
      }),
    ] });

    const result = await handleToolCall({ name: 't', tools, ctx }, { rawArgs: { note: undefined } });

    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('invalid arguments for t');
  });

  it('does not run the handler when the schema validator throws', async () => {
    let ran = false;
    const tools = buildToolIndex({ tools: [
      makeTool({
        name: 't',
        inputSchema: { type: 'object', properties: { note: { type: 'string' } }, additionalProperties: false },
        handler: () => {
          ran = true;
          return { ok: true };
        },
      }),
    ] });

    await handleToolCall({ name: 't', tools, ctx }, { rawArgs: { note: undefined } });

    expect(ran).toBe(false);
  });

  it('reuses the compiled schema validator across repeated calls to the same tool', async () => {
    const handler = ({ args }: { args: Record<string, unknown> }) => ({ received: args });
    const tools = buildToolIndex({ tools: [
      makeTool({
        name: 't',
        inputSchema: { type: 'object', properties: { runId: { type: 'string' } }, additionalProperties: false },
        handler,
      }),
    ] });
    const first = await handleToolCall({ name: 't', tools, ctx }, { rawArgs: { runId: 'r1' } });
    const second = await handleToolCall({ name: 't', tools, ctx }, { rawArgs: { runId: 'r2' } });
    expect(first).toEqual(okResult({ payload: { received: { runId: 'r1' } } }));
    expect(second).toEqual(okResult({ payload: { received: { runId: 'r2' } } }));
  });

  it('returns the exact caller-facing text of a typed refusal', async () => {
    const tools = buildToolIndex({ tools: [makeTool({ name: 't', handler: () => { throw new ToolInputError({ message: 'runId is required (string).' }); } })] });
    const result = await handleToolCall({ name: 't', tools, ctx }, { rawArgs: {} });
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: 'runId is required (string).' }] });
  });

  it('uses fixed copy for a thrown non-Error value', async () => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    const tools = buildToolIndex({ tools: [makeTool({ name: 't', handler: () => { throw 'oops'; } })] });
    const result = await handleToolCall({ name: 't', tools, ctx }, { rawArgs: {} });
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: 'The tool could not finish.' }] });
  });

  it('keeps a secret-bearing untyped handler error out of its exact public result', async () => {
    const tools = buildToolIndex({ tools: [
      makeTool({ name: 't', handler: () => { throw new Error('daemon 400: apikey=abcdefghijklmnopqrstuvwxyz123456'); } }),
    ] });
    const result = await handleToolCall({ name: 't', tools, ctx }, { rawArgs: {} });
    expect(result).toEqual(errorResult({ message: 'The tool could not finish.' }));
  });

  it('awaits an async handler', async () => {
    const tools = buildToolIndex({ tools: [makeTool({ name: 't', handler: async () => Promise.resolve('async-ok') })] });
    const result = await handleToolCall({ name: 't', tools, ctx }, { rawArgs: {} });
    expect(result).toEqual(okResult({ payload: 'async-ok' }));
  });
});

describe('argument normalization and diagnostics (characterization)', () => {
  /** Registers one echo tool and calls it, so the result shows either the canonical args or the refusal. */
  async function callEcho(def: Partial<McpToolDef>, rawArgs: Record<string, unknown> | undefined): Promise<{ text: string; isError: boolean }> {
    const tool: McpToolDef = { name: 'echo', description: 'echo', inputSchema: { type: 'object' }, handler: ({ args }) => args, ...def };
    const result = await handleToolCall({ name: 'echo', tools: buildToolIndex({ tools: [tool] }), ctx }, { rawArgs });
    return { text: (result.content[0] as { text: string }).text, isError: result.isError === true };
  }
  const flat = { type: 'object', properties: { id: { type: 'string' }, limit: { type: 'number' } }, additionalProperties: false } as const;
  const wrapper = { type: 'object', properties: { id: { type: 'string' }, input: { type: 'object' } }, additionalProperties: false } as const;

  it('refuses non-object arguments with a replace instruction', async () => {
    // Malformed-input fixture: the wire type promises a record, an array arrives anyway.
    const rawArgs = [] as unknown as Record<string, unknown>;
    expect(await callEcho({}, rawArgs)).toEqual({ isError: true, text: 'invalid arguments for echo: replace `arguments` with a JSON object' });
  });

  it('accepts a schema without properties and passes extra keys through', async () => {
    expect(await callEcho({}, { a: 1 })).toEqual({ isError: false, text: '{"a":1}' });
  });

  it('renames an alias to its canonical key', async () => {
    expect(await callEcho({ inputSchema: flat, argumentNormalization: { aliases: { name: 'id' } } }, { name: 'x' })).toEqual({ isError: false, text: '{"id":"x"}' });
  });

  it('collapses an alias that repeats the canonical value', async () => {
    expect(await callEcho({ inputSchema: flat, argumentNormalization: { aliases: { name: 'id' } } }, { id: 'x', name: 'x' })).toEqual({ isError: false, text: '{"id":"x"}' });
  });

  it('refuses an alias that contradicts the canonical value', async () => {
    expect(await callEcho({ inputSchema: flat, argumentNormalization: { aliases: { name: 'id' } } }, { id: 'x', name: 'y' })).toEqual({
      isError: true, text: 'invalid arguments for echo: rename `name` to `id` and supply only one value for `id`',
    });
  });

  it('leaves arguments alone when the alias is absent', async () => {
    expect(await callEcho({ inputSchema: flat, argumentNormalization: { aliases: { name: 'id' } } }, { id: 'x' })).toEqual({ isError: false, text: '{"id":"x"}' });
  });

  it('folds stray keys into a missing input object', async () => {
    expect(await callEcho({ inputSchema: wrapper, argumentNormalization: { foldIntoInput: true } }, { id: 'x', q: 1 })).toEqual({ isError: false, text: '{"id":"x","input":{"q":1}}' });
  });

  it('folds stray keys into an existing input object', async () => {
    expect(await callEcho({ inputSchema: wrapper, argumentNormalization: { foldIntoInput: true } }, { input: { a: 1 }, q: 2 })).toEqual({ isError: false, text: '{"input":{"a":1,"q":2}}' });
  });

  it('refuses malformed encoded input before folding', async () => {
    expect(await callEcho({ inputSchema: wrapper, argumentNormalization: { foldIntoInput: true } }, { input: 'x', q: 1 })).toEqual({
      isError: true, text: "invalid arguments for echo: The delegated input is not valid JSON. Send one JSON object containing the tool fields.",
    });
  });

  it('refuses folding a key that input already holds', async () => {
    expect(await callEcho({ inputSchema: wrapper, argumentNormalization: { foldIntoInput: true } }, { input: { q: 1 }, q: 2 })).toEqual({
      isError: true, text: "invalid arguments for echo: put the tool's own arguments inside `input`",
    });
  });

  it('does not fold when there are no stray keys, then validates normally', async () => {
    expect(await callEcho({ inputSchema: wrapper, argumentNormalization: { foldIntoInput: true } }, { input: { id: 'x' } })).toEqual({ isError: false, text: '{"input":{"id":"x"}}' });
  });

  it('tells a flat strict tool to move a nested known key to the top level', async () => {
    expect(await callEcho({ inputSchema: flat }, { input: { id: 'x' } })).toEqual({ isError: true, text: 'invalid arguments for echo: move `input.id` to top-level `id`' });
  });

  it('reports the unknown input key when the nested object holds no known key', async () => {
    expect(await callEcho({ inputSchema: flat }, { input: { other: 1 } })).toEqual({ isError: true, text: 'invalid arguments for echo: remove unknown argument `input`' });
  });

  it('reports the unknown input key when input is not an object', async () => {
    expect(await callEcho({ inputSchema: flat }, { input: 'id' })).toEqual({ isError: true, text: 'invalid arguments for echo: remove unknown argument `input`' });
  });

  it('skips the move hint when the schema declares patternProperties', async () => {
    const schema = { ...flat, patternProperties: { '^x-': {} } };
    expect(await callEcho({ inputSchema: schema }, { input: { id: 'x' } })).toEqual({ isError: true, text: 'invalid arguments for echo: remove unknown argument `input`' });
  });

  it('skips the move hint when the schema allows additional properties', async () => {
    const schema = { type: 'object', properties: { id: { type: 'string' } } } as const;
    expect(await callEcho({ inputSchema: schema }, { input: { id: 'x' } })).toEqual({ isError: false, text: '{"input":{"id":"x"}}' });
  });

  it('refuses an explicitly undefined argument value', async () => {
    expect(await callEcho({}, { a: undefined })).toEqual({ isError: true, text: 'invalid arguments for echo: remove `a` or supply a JSON value instead of undefined' });
  });

  it('names a missing required argument at the top level', async () => {
    const schema = { ...flat, required: ['id'] };
    expect(await callEcho({ inputSchema: schema }, {})).toEqual({ isError: true, text: `invalid arguments for echo: supply required argument \`id\`; Input schema: ${JSON.stringify(schema)}` });
  });

  it('names a missing required argument inside a nested object by its dotted path', async () => {
    const schema = { type: 'object', properties: { opts: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } } } as const;
    expect(await callEcho({ inputSchema: schema }, { opts: {} })).toEqual({ isError: true, text: `invalid arguments for echo: supply required argument \`opts.id\`; Input schema: ${JSON.stringify(schema)}` });
  });

  it('an empty first call lists every required argument and its type in one repair contract', async () => {
    const schema = { type: 'object', required: ['themeId', 'path'], properties: {
      themeId: { type: 'string', minLength: 1 }, path: { type: 'string', minLength: 1 },
    }, additionalProperties: false } satisfies McpToolDef['inputSchema'];
    const result = await callEcho({ inputSchema: schema }, {});
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Input schema: ${JSON.stringify(schema)}`);
  });

  it('repairs with a schema of exactly 4096 UTF-8 bytes, but never a truncated larger one', async () => {
    const exact = { type: 'object' as const, required: ['id'], properties: { id: { type: 'string' } }, description: '' };
    // Spaced prose: one unbroken run would be redacted as a possible secret.
    exact.description = 'ab '.repeat(2000).slice(0, 4096 - Buffer.byteLength(JSON.stringify(exact)));
    expect((await callEcho({ inputSchema: exact }, {})).text).toContain(`Input schema: ${JSON.stringify(exact)}`);
    const oversized = { ...exact, description: '界'.repeat(1400) };
    expect((await callEcho({ inputSchema: oversized }, {})).text).toBe(
      'invalid arguments for echo: supply required argument `id`; Input schema exceeds 4096 bytes. Call describe_tool before execution.');
  });

  it('names an unknown nested argument by its dotted path', async () => {
    const schema = { type: 'object', properties: { opts: { type: 'object', properties: {}, additionalProperties: false } } } as const;
    expect(await callEcho({ inputSchema: schema }, { opts: { z: 1 } })).toEqual({ isError: true, text: 'invalid arguments for echo: remove unknown argument `opts.z`' });
  });

  it('decodes JSON-pointer escapes in a mistyped field path', async () => {
    const schema = { type: 'object', properties: { 'a/b~c': { type: 'number' } } } as const;
    expect(await callEcho({ inputSchema: schema }, { 'a/b~c': 'x' })).toEqual({ isError: true, text: 'invalid arguments for echo: change `a/b~c`: expected type number' });
  });

  it('refuses malformed arguments without forwarding the getter failure', async () => {
    // Malformed-input fixture: a getter that throws a bare string, which JSON-RPC input never carries.
    const rawArgs = Object.defineProperty({}, 'a', { enumerable: true, get: () => { throw 'getter blew up'; } }) as Record<string, unknown>;
    expect(await callEcho({}, rawArgs)).toEqual({ isError: true, text: 'invalid arguments for echo: Supply a valid JSON object.' });
  });

  it('describes a root-level violation as `arguments`', async () => {
    const schema = { type: 'object', minProperties: 1 } as const;
    expect(await callEcho({ inputSchema: schema }, {})).toEqual({ isError: true, text: 'invalid arguments for echo: change `arguments`: supply at least 1 properties' });
  });
});

describe('daemonCallOptions (characterization)', () => {
  it('maps a bare context to only the injected fetch', async () => {
    const { daemonCallOptions } = await import('../tool-protocol.js');
    expect(daemonCallOptions({ ctx })).toEqual({ fetchImpl: fetch });
  });

  it('copies auth headers, diagnostic IDs and the cancellation signal when present', async () => {
    const { daemonCallOptions } = await import('../tool-protocol.js');
    const signal = new AbortController().signal;
    const authHeaders = { Authorization: 'Bearer ' + 'x'.repeat(8) };
    const options = daemonCallOptions({ ctx: { ...ctx, authHeaders, diagnosticToolIds: ['t'], signal } });
    expect(options).toEqual({ fetchImpl: fetch, diagnosticToolIds: ['t'], headers: authHeaders, signal });
    expect(options.headers).not.toBe(authHeaders);
  });
});

it('MCP marks partial and total batch failures as errors while retaining every item', () => {
  for (const results of [
    [{ ok: true, result: 'edited' }, { ok: false, error: 'missing' }],
    [{ ok: false, error: 'missing' }],
  ]) {
    const payload = { batch: true, results };
    expect(okResult({ payload })).toEqual({ isError: true, content: [{ type: 'text', text: JSON.stringify(payload) }] });
  }
  const payload = { isError: true, content: [{ type: 'text', text: 'refused' }] };
  expect(okResult({ payload })).toEqual(payload);
});


it.each([
  { type: 'text', text: 7 },
  { type: 'audio', data: 7, mimeType: 'audio/wav' },
  { type: 'resource_link', uri: 7, name: 'bad' },
])('stringifies a mixed content envelope when any SDK block is malformed: %j', malformed => {
  const payload = { content: [{ type: 'text', text: 'valid' }, malformed] };
  expect(okResult({ payload })).toEqual({ content: [{ type: 'text', text: JSON.stringify(payload) }] });
});

it('returns typed content while dropping malformed structured metadata', () => {
  const content = [{ type: 'text', text: 'Batch response' }];
  expect(okResult({ payload: { content, structuredContent: ['not', 'a', 'record'], isError: true } }))
    .toStrictEqual({ content, isError: true });
  expect(okResult({ payload: { content, structuredContent: { source: 'report' } } }))
    .toStrictEqual({ content, structuredContent: { source: 'report' } });
});

it('shows a typed daemon input refusal in its own words without recording an incident', async () => {
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-0100-0000-0000-0000'], iso: '2026-12-01T00:00:00Z' });
  const token = 'scoped-test-credential';
  const tool = createExecuteDelegatedToolTool({ runId: 'run-1' }, { generateToolUseId: () => 'call-1' });
  const code = 'BAD_REQUEST';
  const message = 'INVALID_VALUE: Choose a supported value.';
  const fetchImpl = async (): Promise<Response> => Response.json({
    error: { code, message: message + ' ' + token },
  }, { status: 400 });
  const result = await handleToolCall({ name: tool.name, tools: buildToolIndex({ tools: [tool] }),
    ctx: { ...ctx, reporter, fetchImpl, authHeaders: { Authorization: 'Bearer ' + token } },
  }, { rawArgs: { toolId: 'probe', input: {} } });
  const safeMessage = message + ' [redacted]';
  expect(result).toEqual({
    isError: true, content: [{ type: 'text', text: safeMessage }],
    structuredContent: { code, message: safeMessage },
  });
  expect(reports).toHaveLength(0);
});

it('keeps a daemon refusal incident id beside its own words', async () => {
  const requestId = 'ERR-0100-0000-0000-0000';
  const tool = createExecuteDelegatedToolTool({ runId: 'run-1' }, { generateToolUseId: () => 'call-1' });
  const fetchImpl = async (): Promise<Response> => Response.json({
    error: { code: 'BAD_REQUEST', message: 'PAGE_NOT_FOUND: no such page.', requestId },
  }, { status: 400 });
  const result = await handleToolCall({ name: tool.name, tools: buildToolIndex({ tools: [tool] }),
    ctx: { ...ctx, fetchImpl },
  }, { rawArgs: { toolId: 'probe', input: {} } });
  expect(result.content).toEqual([{ type: 'text', text: `PAGE_NOT_FOUND: no such page. (error ${requestId})` }]);
});

it('reports a local fault once and preserves an authenticated daemon incident without reporting it again', async () => {
  const localId = 'ERR-0100-0000-0000-0000';
  const upstreamId = 'ERR-0200-0000-0000-0000';
  const { reporter, reports } = createRecordingReporter({ ids: [localId], iso: '2026-12-01T00:00:00Z' });
  const refusal = makeTool({ name: 'refusal', handler: () => { throw new ToolInputError({ message: 'Supply a title.' }); } });
  const broken = makeTool({ name: 'broken', handler: () => { throw new Error('private tenant label'); } });
  const gateway = createExecuteDelegatedToolTool({ runId: 'run-1' }, { generateToolUseId: () => 'call-1' });
  const tools = buildToolIndex({ tools: [refusal, broken, gateway] });
  const fetchImpl = async (): Promise<Response> => Response.json({
    error: { code: 'INTERNAL_ERROR', message: 'upstream private label', requestId: upstreamId },
  }, { status: 500 });
  const context = { ...ctx, reporter, fetchImpl, authHeaders: { Authorization: 'Bearer scoped-token' } };
  const call = (name: string, rawArgs: Record<string, unknown> = {}) => handleToolCall({ name, tools, ctx: context }, { rawArgs });

  expect(await call('refusal')).toEqual(errorResult({ message: 'Supply a title.' }));
  expect(reports).toHaveLength(0);
  expect(await call('broken')).toEqual(errorResult({ message: `The tool could not finish. Share the error reference with support. (error ${localId})` }));
  expect(reports.map(report => report.context.incidentId)).toEqual([localId]);
  expect(await call(gateway.name, { toolId: 'probe', input: {} })).toEqual(
    errorResult({ message: `The tool could not finish. Share the error reference with support. (error ${upstreamId})` }),
  );
  expect(reports).toHaveLength(1);
});

const responsesWithoutReceipt: { peerId: string; authHeaders: Record<string, string> }[] = [
  { peerId: UNAVAILABLE_ERROR_ID, authHeaders: { Authorization: 'Bearer scoped-token' } },
  { peerId: 'ERR-0200-0000-0000-0000', authHeaders: {} },
];

it.each(responsesWithoutReceipt)('records a daemon failure locally when its reference is unavailable or untrusted ($peerId)', async ({ peerId, authHeaders }) => {
  const localId = 'ERR-0100-0000-0000-0000';
  const { reporter, reports } = createRecordingReporter({ ids: [localId], iso: '2026-12-01T00:00:00Z' });
  const tool = createExecuteDelegatedToolTool({ runId: 'run-1' }, { generateToolUseId: () => 'call-1' });
  const tools = buildToolIndex({ tools: [tool] });
  const fetchImpl = async (): Promise<Response> => Response.json({
    error: { code: 'INTERNAL_ERROR', message: 'upstream private label', requestId: peerId },
  }, { status: 500 });
  const result = await handleToolCall({ name: tool.name, tools, ctx: { ...ctx, reporter, fetchImpl, authHeaders } }, {
    rawArgs: { toolId: 'probe', input: {} },
  });
  expect(result).toEqual(errorResult({ message: `The tool could not finish. Share the error reference with support. (error ${localId})` }));
  expect(reports.map(report => report.context.incidentId)).toEqual([localId]);
});

it('names the record ids of a refusal in the text as well as the structured content', async () => {
  const tool: McpToolDef = {
    name: 'pick_record', description: 'Picks a record', inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      throw new DaemonHttpError({ message: 'Select a record.', status: 400 }, { code: 'BAD_REQUEST', recordIds: ['rec-1', 'rec-2'] });
    },
  };
  const result = await handleToolCall({ name: tool.name, tools: buildToolIndex({ tools: [tool] }), ctx });
  expect(result.structuredContent).toEqual({ recordIds: ['rec-1', 'rec-2'] });
  expect(result.content).toEqual([{ type: 'text', text: 'Select a record.' }, { type: 'text', text: 'Record ids: rec-1, rec-2' }]);
});

it('keeps the record ids of a conflict', async () => {
  const conflict = { kind: 'conflict' as const, message: 'The record changed.', action: 'Reload it.' };
  const tool: McpToolDef = {
    name: 'save_record', description: 'Saves a record', inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      throw new DaemonHttpError({ message: conflict.message, status: 409 }, { code: 'CONFLICT', conflict, recordIds: ['rec-1'] });
    },
  };
  const result = await handleToolCall({ name: tool.name, tools: buildToolIndex({ tools: [tool] }), ctx });
  expect(result.structuredContent).toEqual({ ...conflict, recordIds: ['rec-1'] });
  expect(result.content).toEqual([{ type: 'text', text: 'The record changed. Reload it.' }, { type: 'text', text: 'Record ids: rec-1' }]);
});

it('keeps every sibling field beside typed content, leaving client metadata out', () => {
  const content = [{ type: 'image', mimeType: 'image/png', data: 'AAAA' }];
  expect(okResult({ payload: { content, assetId: 'asset-1', size: { width: 2 }, _meta: { private: true } } }))
    .toStrictEqual({ content: [...content, { type: 'text', text: '{"assetId":"asset-1","size":{"width":2}}' }] });
});
