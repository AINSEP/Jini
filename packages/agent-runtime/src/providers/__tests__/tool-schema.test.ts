import { describe, expect, it } from 'vitest';
import { compileOperationSchema } from '../operation-schema.js';
import { runFixtureTurn, startStubProviderServer } from './transport-fixture.js';
import type { ProviderProtocol } from '../provider-tool-policy.js';

const protocols = ['anthropic', 'openai', 'azure', 'google'] as const satisfies readonly ProviderProtocol[];
const FORBIDDEN = ['oneOf', 'anyOf', 'allOf', 'enum', 'const', 'not', '$ref'];
const aliases = {
  type: 'object', additionalProperties: false,
  properties: { id: { type: 'string' }, toolId: { type: 'string' }, name: { type: 'string' } },
  anyOf: [{ required: ['id'] }, { required: ['toolId'] }, { required: ['name'] }],
};

function expectSafeRoot(schema: Record<string, unknown>) {
  expect(schema.type).toBe('object');
  expect(Object.keys(schema).filter(key => FORBIDDEN.includes(key))).toEqual([]);
}

describe('operation schemas sent to providers', () => {
  it.each(protocols)('%s: strict and fallback projections have a safe root', protocol => {
    for (const schema of [aliases, { type: 'object', enum: [{}], additionalProperties: false, properties: {} }]) {
      for (const strict of [false, true]) expectSafeRoot(compileOperationSchema({ schema, protocol }, { strict }).schema);
    }
  });

  it.each(protocols)('%s: the request carries the merged schema and the rule in the description', async protocol => {
    let body: Record<string, unknown> = {};
    const baseUrl = await startStubProviderServer({ handler: (_count, sent) => { body = sent; return { status: 500, body: '{}' }; } });
    await runFixtureTurn({
      protocol, apiKey: 'k', model: 'm', system: 's', messages: [{ role: 'user', content: 'hi' }],
      tools: [{ id: 'describe_tool', description: 'Describe.', inputSchema: aliases }],
      executeTool: async () => ({ content: '' }), onEvent: () => {}, baseUrl,
    }).catch(() => {});
    const tools = body.tools as Record<string, any>[];
    const tool = protocol === 'anthropic' ? tools[0]! : protocol === 'google' ? tools[0]!.functionDeclarations[0] : tools[0]!.function;
    expectSafeRoot(protocol === 'anthropic' ? tool.input_schema : tool.parameters);
    expect(tool.description).toBe('Describe.\nGive one of: id, toolId, name.');
  });
});
