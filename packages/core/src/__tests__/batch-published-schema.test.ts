import { describe, expect, it } from 'vitest';
import { batchDescriptorFor, batchItemRequiredFields } from '../index.js';

describe('published batch requirements', () => {
  it('requires the original single-call fields or the batch envelope', () => {
    const descriptor = { id: 'versioned_write', inputSchema: {
      type: 'object', required: ['entryId', 'expectedVersion'], additionalProperties: false,
      properties: { entryId: { type: 'string' }, expectedVersion: { type: 'integer', minimum: 0 } },
    } };
    const before = structuredClone(descriptor);
    const batched = batchDescriptorFor({ descriptor, tool: { toolId: descriptor.id } });

    expect(batched.inputSchema).toMatchObject({
      allOf: [{ anyOf: [{ required: ['items'] }, { required: ['entryId', 'expectedVersion'] }] }],
      additionalProperties: false,
      properties: { expectedVersion: { type: 'integer', minimum: 0 } },
    });
    expect(batched.inputSchema).not.toHaveProperty('required');
    expect(batchItemRequiredFields({ inputSchema: batched.inputSchema })).toEqual(['entryId', 'expectedVersion']);
    expect(descriptor).toEqual(before);
  });

  it('appends the requirement without replacing existing composition or symbol metadata', () => {
    const metadata = Symbol('host metadata');
    const allOf = [{ properties: { title: { maxLength: 40 } } }];
    const anyOf = [{ properties: { title: { const: 'Draft' } } }, { properties: { title: { const: 'Published' } } }];
    const descriptor = { id: 'write', inputSchema: {
      type: 'object', required: ['id'], properties: { id: { type: 'string' }, title: { type: 'string' } },
      allOf, anyOf, [metadata]: 'retained',
    } };
    const batched = batchDescriptorFor({ descriptor, tool: { toolId: descriptor.id } });

    expect(batched.inputSchema).toMatchObject({
      allOf: [...allOf, { anyOf: [{ required: ['items'] }, { required: ['id'] }] }],
      anyOf, [metadata]: 'retained',
    });
    expect(descriptor.inputSchema.allOf).toEqual([{ properties: { title: { maxLength: 40 } } }]);
    expect(descriptor.inputSchema.anyOf).toEqual(anyOf);
    expect(batchItemRequiredFields({ inputSchema: { ...(batched.inputSchema as object) } })).toEqual(['id']);
  });

  it.each([{}, { required: [] }])('adds no requirement when the original schema requires nothing: %j', fields => {
    const descriptor = { id: 'optional_write', inputSchema: { type: 'object', properties: {}, ...fields } };
    const batched = batchDescriptorFor({ descriptor, tool: { toolId: descriptor.id } });
    expect(batched.inputSchema).not.toHaveProperty('allOf');
    expect(batchItemRequiredFields({ inputSchema: batched.inputSchema })).toEqual([]);
  });
});
