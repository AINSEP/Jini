import { describe, expect, it } from 'vitest';
import { providerSafeToolSchema, withSchemaNote } from '../tool-schema.js';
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

describe('providerSafeToolSchema', () => {
  it('returns a safe root untouched', () => {
    const schema = { type: 'object', properties: { a: { anyOf: [{ type: 'string' }, { type: 'null' }] } } };
    expect(providerSafeToolSchema({ schema }).schema).toBe(schema);
    expect(providerSafeToolSchema({ schema }).note).toBeUndefined();
  });

  it('gives a missing or non-object schema an empty object root', () => {
    expect(providerSafeToolSchema({ schema: undefined }).schema).toEqual({ type: 'object', properties: {} });
    expect(providerSafeToolSchema({ schema: {} }).schema).toEqual({ type: 'object', properties: {} });
  });

  it('keeps every field of alias alternatives and states the rule', () => {
    const result = providerSafeToolSchema({ schema: aliases });
    expect(result.schema).toEqual({ type: 'object', additionalProperties: false, properties: aliases.properties });
    expect(result.note).toBe('Give one of: id, toolId, name.');
  });

  it('merges variant properties and requires only what every variant requires', () => {
    const result = providerSafeToolSchema({ schema: { oneOf: [
      { type: 'object', additionalProperties: false, required: ['action', 'name'], properties: { action: { const: 'create', type: 'string' }, name: { type: 'string' } } },
      { type: 'object', additionalProperties: false, required: ['action', 'id'], properties: { action: { const: 'delete', type: 'string' }, id: { type: 'string' } } },
    ] } });
    expect(result.schema).toEqual({
      type: 'object', additionalProperties: false, required: ['action'],
      properties: { action: { type: 'string', enum: ['create', 'delete'] }, name: { type: 'string' }, id: { type: 'string' } },
    });
    expect(result.note).toBe('For action=create also give name; for action=delete also give id.');
  });

  it('keeps conflicting definitions as a nested union and nested unions as they are', () => {
    const nested = { anyOf: [{ type: 'boolean' }, { type: 'null' }] };
    const result = providerSafeToolSchema({ schema: { anyOf: [
      { type: 'object', properties: { value: { type: 'string' }, flag: nested } },
      { type: 'object', properties: { value: { type: 'integer' } } },
      { type: 'null' },
    ] } });
    expect(result.schema).toEqual({ type: 'object', properties: { value: { anyOf: [{ type: 'string' }, { type: 'integer' }] }, flag: nested } });
  });

  it('resolves a root $ref, keeps $defs and inlines pointers into removed keywords', () => {
    const result = providerSafeToolSchema({ schema: {
      $ref: '#/$defs/input',
      $defs: { input: { type: 'object', required: ['item'], properties: { item: { $ref: '#/$defs/item' } } }, item: { type: 'string' } },
    } });
    expect(result.schema).toMatchObject({ type: 'object', required: ['item'], properties: { item: { $ref: '#/$defs/item' } } });
    expect(result.schema).toHaveProperty(['$defs', 'item']);
    expectSafeRoot(result.schema);
    const pointed = providerSafeToolSchema({ schema: { type: 'object', anyOf: [
      { properties: { a: { type: 'string' } } }, { properties: { b: { $ref: '#/anyOf/0/properties/a' } } },
    ] } });
    expect(pointed.schema.properties).toEqual({ a: { type: 'string' }, b: { type: 'string' } });
  });

  it('combines allOf, drops root not, enum and const, and survives a cycle', () => {
    const result = providerSafeToolSchema({ schema: {
      type: 'object', required: ['a'], properties: { a: { type: 'string' } },
      allOf: [{ required: ['b'], properties: { b: { type: 'number' } } }, { anyOf: [{ required: ['a'] }, { required: ['items'] }] }],
      not: { required: ['a', 'b'] },
    } });
    expect(result.schema).toEqual({ type: 'object', required: ['a', 'b'], properties: { a: { type: 'string' }, b: { type: 'number' } } });
    expect(result.note).toBe('Do not give a and b together.');
    expectSafeRoot(providerSafeToolSchema({ schema: { type: 'object', enum: [{}], const: {} } }).schema);
    expectSafeRoot(providerSafeToolSchema({ schema: { $ref: '#' } }).schema);
  });

  it('appends the note after the description', () => {
    expect(withSchemaNote('Read it.', 'Give one of: id.')).toBe('Read it.\nGive one of: id.');
    expect(withSchemaNote(undefined, 'Give one of: id.')).toBe('Give one of: id.');
    expect(withSchemaNote('Read it.', undefined)).toBe('Read it.');
  });
});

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
