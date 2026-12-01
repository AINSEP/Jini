import { Validator, type Schema } from '@cfworker/json-schema';
import { batchDescriptorFor } from '@jini-ai/core';
import { describe, expect, it } from 'vitest';
import { toolsToList, type McpToolDef } from '../tool-protocol.js';
import { parseMcpToolInputSchema } from '../adapters/sdk-wire.js';

function versionedTool({ toolId, targetField }: { toolId: string; targetField: string }): McpToolDef {
  const descriptor = batchDescriptorFor({ descriptor: {
    id: toolId, description: 'Updates a versioned record.', inputSchema: {
      type: 'object', additionalProperties: false, required: [targetField, 'expectedVersion'],
      properties: {
        [targetField]: { type: 'string', minLength: 1 },
        expectedVersion: { type: 'integer', minimum: 0 }, title: { type: 'string' },
      },
    },
  }, tool: { toolId, maxItems: 2 } });
  return { name: toolId, description: descriptor.description!, handler: ({ args }) => args,
    inputSchema: parseMcpToolInputSchema({ inputSchema: descriptor.inputSchema, toolId }) };
}

function callCases({ targetField }: { targetField: string }) {
  const single = { [targetField]: 'record', expectedVersion: 3, title: 'Updated' };
  return [
    { label: 'valid single call', input: single, valid: true },
    { label: 'version zero', input: { ...single, expectedVersion: 0 }, valid: true },
    { label: 'missing version', input: { [targetField]: 'record', title: 'Updated' }, valid: false },
    { label: 'missing target', input: { expectedVersion: 3 }, valid: false },
    { label: 'empty single call', input: {}, valid: false },
    { label: 'invented version', input: { ...single, expectedVersion: 'latest' }, valid: false },
    { label: 'negative version', input: { ...single, expectedVersion: -1 }, valid: false },
    { label: 'fractional version', input: { ...single, expectedVersion: 1.5 }, valid: false },
    { label: 'invalid target', input: { ...single, [targetField]: 7 }, valid: false },
    { label: 'unknown field', input: { ...single, invented: true }, valid: false },
    { label: 'canonical batch', input: { items: [single, { ...single, expectedVersion: 4 }] }, valid: true },
    { label: 'legacy shared version', input: { expectedVersion: 3, items: [{ [targetField]: 'record' }] }, valid: true },
    { label: 'legacy shared target and version', input: { ...single, items: [{ title: 'First' }, { title: 'Second' }] }, valid: true },
    { label: 'empty batch', input: { items: [] }, valid: false },
    { label: 'oversized batch', input: { items: [single, single, single] }, valid: false },
    { label: 'non-array batch with complete single fields', input: { ...single, items: 'wrong' }, valid: false },
    { label: 'non-object item', input: { items: [null] }, valid: false },
  ];
}

describe.each([
  { toolId: 'seo_set_entry_overrides', targetField: 'entryId' },
  { toolId: 'forms_update_definition', targetField: 'formId' },
])('$toolId published batch schema', ({ toolId, targetField }) => {
  it.each(callCases({ targetField }))('$label has validity $valid', ({ input, valid }) => {
    const [published] = toolsToList({ tools: [versionedTool({ toolId, targetField })] });
    const validator = new Validator(structuredClone(published!.inputSchema) as Schema, '2020-12', true);
    expect(validator.validate(input).valid).toBe(valid);
  });
});

it('keeps existing composition constraints and embedded recursive references after MCP publication', () => {
  const descriptor = batchDescriptorFor({ descriptor: { id: 'write_tree', inputSchema: {
    type: 'object', required: ['expectedVersion'], additionalProperties: false,
    properties: {
      expectedVersion: { type: 'integer', minimum: 0 },
      body: { $defs: { node: { type: 'object', required: ['label'], properties: {
        label: { type: 'string' }, child: { $ref: '#/$defs/node' },
      } } }, $ref: '#/$defs/node' },
      title: { type: 'string' },
    },
    allOf: [{ properties: { title: { maxLength: 8 } } }],
    anyOf: [{ properties: { title: { const: 'Draft' } } }, { properties: { title: { const: 'Published' } } }],
  } }, tool: { toolId: 'write_tree' } });
  const tool: McpToolDef = { name: descriptor.id, description: 'Writes a tree.', handler: ({ args }) => args,
    inputSchema: parseMcpToolInputSchema({ inputSchema: descriptor.inputSchema, toolId: descriptor.id }) };
  const [published] = toolsToList({ tools: [tool] });
  const validator = new Validator(structuredClone(published!.inputSchema) as Schema, '2020-12', true);
  const valid = { expectedVersion: 3, title: 'Draft', body: { label: 'parent', child: { label: 'child' } } };

  expect(validator.validate(valid).valid).toBe(true);
  expect(validator.validate({ title: valid.title, body: valid.body }).valid).toBe(false);
  expect(validator.validate({ ...valid, title: 'Published' }).valid).toBe(false);
  expect(validator.validate({ ...valid, title: 'Other' }).valid).toBe(false);
  expect(validator.validate({ ...valid, body: { label: 'parent', child: {} } }).valid).toBe(false);
  expect(validator.validate({ items: [{ expectedVersion: 3 }], title: 'Other' }).valid).toBe(false);
});
