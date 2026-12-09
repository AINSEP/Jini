import { describe, expect, it, vi } from 'vitest';
import { createCommandValidation } from '../tool-command-validation.js';

describe('host-injected command validation', () => {
  it('shares one compiled validator for the same schema across adapters and descriptors', () => {
    const schema = { type: 'object', required: ['field'], properties: { field: { type: 'string' } } };
    const compiler = vi.fn(() => ({ validate: () => ({ valid: true, errors: [] }) }));
    const otherCompiler = vi.fn(compiler);
    const gateway = createCommandValidation(compiler);
    const projection = createCommandValidation(otherCompiler);
    const first = gateway.compileToolSchema({ schema });
    expect(projection.compileToolSchema({ schema })).toBe(first);
    expect(gateway.inspectCommand({ id: 'first', inputSchema: schema, inputExample: { field: 'example' } })).toHaveProperty('command');
    expect(gateway.inspectCommand({ id: 'second', inputSchema: schema, inputExample: { field: 'another' } })).toHaveProperty('command');
    expect(compiler).toHaveBeenCalledOnce();
    expect(otherCompiler).not.toHaveBeenCalled();
  });

  it('keeps a bad example unavailable with a field name and without echoing example values', () => {
    const schema = { type: 'object', properties: { field: { type: 'string' } } };
    const validation = createCommandValidation(() => ({ validate: () => ({ valid: false, errors: [
      { keyword: 'type', instanceLocation: '#/field', keywordLocation: '#/properties/field/type', error: 'Private example value' },
    ] }) }));
    const unavailable = validation.inspectCommand({ id: 'preview', inputSchema: schema, inputExample: { field: 42 } });
    expect(unavailable).toMatchObject({ reason: expect.stringMatching(/preview.*field/i) });
    expect(unavailable.descriptor.inputExample).toBeUndefined();
    expect(JSON.stringify(unavailable)).not.toContain('Private example value');
  });

  it('does not retry a failing compiler for two commands using the same schema object', () => {
    const inputSchema = { type: 'object' };
    const compiler = vi.fn(() => { throw new Error('Private compiler details'); });
    const validation = createCommandValidation(compiler);
    for (const id of ['first', 'second']) {
      expect(validation.inspectCommand({ id, inputSchema })).toMatchObject({ reason: expect.stringContaining(id) });
    }
    expect(compiler).toHaveBeenCalledOnce();
  });
});
