import { describe, expect, it, vi } from 'vitest';
import { Validator } from '@cfworker/json-schema';
import { buildCommandRecovery, createCommandValidation } from '../tool-command-validation.js';
import type { ToolDescriptor } from '../tool-registry.js';
import { commandIssueSummary } from '../tool-command-contract.js';

describe('host-injected command validation', () => {
  it('drops a non-object example without synthesizing a replacement or skipping call validation', () => {
    const inputSchema = { type: 'object', required: ['label'], properties: { label: { type: 'string' } } };
    const accepted = { label: 'accepted' };
    const validate = vi.fn((value: unknown) => ({ valid: value === accepted, errors: [] }));
    const validation = createCommandValidation(() => ({ validate }));
    const result = validation.inspectCommand({ id: 'label', inputSchema, inputExample: [] as unknown as NonNullable<ToolDescriptor['inputExample']> });
    expect(result).toMatchObject({
      descriptor: { id: 'label', inputSchema },
      exampleDiagnostic: 'label: input example ignored — expected a JSON object',
    });
    expect(result.descriptor).not.toHaveProperty('inputExample');
    expect(validate).not.toHaveBeenCalled();
    if (!('command' in result)) throw new Error('The command should still be callable.');
    expect(result.command.validate(accepted)).toEqual([]);
    expect(validate).toHaveBeenCalledExactlyOnceWith(accepted);
  });

  it('ignores an invalid first schema example instead of substituting the second one', () => {
    const contract = { type: 'object', required: ['label'], properties: { label: { type: 'string' } } };
    const inputSchema = { ...contract, examples: [{ label: 9n }, { label: 'second' }] };
    const compile = vi.fn(() => ({ validate: () => ({ valid: true, errors: [] }) }));
    const validation = createCommandValidation(compile);
    const result = validation.inspectCommand({ id: 'annotated', inputSchema });
    expect(result).toMatchObject({
      exampleDiagnostic: 'annotated: input example ignored — could not be read as JSON',
      command: { descriptor: { id: 'annotated', inputSchema: contract } },
    });
    expect(result.descriptor.inputSchema).toEqual(contract);
    expect(result.descriptor).not.toHaveProperty('inputExample');
    expect(compile).toHaveBeenCalledExactlyOnceWith(contract);
  });

  it('isolates authored-only and safe generation caches for the same descriptor', () => {
    const inputSchema = { type: 'object', required: ['query'], properties: { query: { type: 'string' } } };
    const validation = createCommandValidation(() => ({ validate: () => ({ valid: true, errors: [] }) }));
    const descriptor = { id: 'search', inputSchema };
    expect(validation.inspectCommand(descriptor).descriptor.inputExample).toEqual({ query: 'example' });
    const authoredOnly = validation.inspectCommand(descriptor, { generateExample: false });
    expect(authoredOnly).toHaveProperty('command');
    expect(authoredOnly.descriptor).not.toHaveProperty('inputExample');
    expect(validation.inspectCommand(descriptor).descriptor.inputExample).toEqual({ query: 'example' });
  });

  it('omits unsafe nested examples while keeping the command validator active', () => {
    const inputSchema = { type: 'object', required: ['label', 'destination'], properties: {
      label: { type: 'string' }, destination: { type: 'object', required: ['recipient'], properties: { recipient: { type: 'string' } } },
    } };
    const validation = createCommandValidation(() => ({ validate: () => ({ valid: false, errors: [
      { keyword: 'required', instanceLocation: '#', keywordLocation: '#/required', error: 'Required property "label" not found.' },
    ] }) }));
    const checked = validation.compileCommandValidator({ id: 'deliver', inputSchema });
    expect(checked.descriptor).toEqual({ id: 'deliver', inputSchema });
    expect(checked.validate({})).toEqual([
      { keyword: 'required', instanceLocation: '#', keywordLocation: '#/required', error: 'Required property "label" not found.' },
    ]);
  });

  it('labels safe synthesized values without replacing the host notes or labeling an authored example', () => {
    const inputSchema = { type: 'object', required: ['label'], properties: { label: { type: 'string' } } };
    const validation = createCommandValidation(() => ({ validate: () => ({ valid: true, errors: [] }) }));
    const descriptor = { id: 'label_row', inputSchema, usageNotes: 'Labels the current row.' };
    expect(validation.inspectCommand(descriptor).descriptor).toMatchObject({
      inputExample: { label: 'example' },
      usageNotes: 'Labels the current row.\n\nExample values illustrate the input shape. Replace placeholders with values from the current app.',
    });
    expect(validation.inspectCommand({ ...descriptor, inputExample: { label: 'Reviewed' } }).descriptor.usageNotes)
      .toBe(descriptor.usageNotes);
  });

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

  it('ignores a bad example and diagnoses the field without echoing example values', () => {
    const schema = { type: 'object', properties: { field: { type: 'string' } } };
    const validation = createCommandValidation(() => ({ validate: () => ({ valid: false, errors: [
      { keyword: 'type', instanceLocation: '#/field', keywordLocation: '#/properties/field/type', error: 'Private example value' },
    ] }) }));
    const result = validation.inspectCommand({ id: 'preview', inputSchema: schema, inputExample: { field: 42 } });
    expect(result).toMatchObject({
      exampleDiagnostic: 'preview: input example ignored — does not match field "/field"',
      command: { descriptor: { inputSchema: schema } },
    });
    expect(result.descriptor).not.toHaveProperty('inputExample');
    expect(JSON.stringify(result)).not.toContain('Private example value');
  });

  it('does not retry a failing compiler for two commands using the same schema object', () => {
    const inputSchema = { type: 'object' };
    const compiler = vi.fn(() => { throw new Error('Private compiler details'); });
    const validation = createCommandValidation(compiler);
    for (const id of ['first', 'second']) {
      const result = validation.inspectCommand({ id, inputSchema });
      expect(result).toMatchObject({ reason: `Command "${id}" is unavailable because its input schema cannot be checked (invalid schema definition).` });
      expect(JSON.stringify(result)).not.toContain('Private compiler details');
    }
    expect(compiler).toHaveBeenCalledOnce();
  });

  it('omits the example when generation fails without discarding the compiled schema', () => {
    const properties = Object.defineProperty({}, 'field', {
      get() { throw new Error('Private generator details'); },
    });
    const schema = { type: 'object', required: ['field'], properties };
    const compiler = vi.fn(() => ({ validate: () => ({ valid: true, errors: [] }) }));
    const result = createCommandValidation(compiler).inspectCommand({ id: 'generate', inputSchema: schema });
    expect(compiler).toHaveBeenCalledOnce();
    expect(result).toHaveProperty('command');
    expect(result.descriptor).not.toHaveProperty('inputExample');
    expect(JSON.stringify(result)).not.toContain('Private generator details');
  });

  it('reports an unreadable authored example without publishing it', () => {
    const inputExample = { toJSON() { throw new Error('Private author details'); } } as unknown as { field: string };
    const validation = createCommandValidation(() => ({ validate: () => ({ valid: true, errors: [] }) }));
    const result = validation.inspectCommand({ id: 'authored', inputSchema: { type: 'object' }, inputExample });
    expect(result).toMatchObject({ exampleDiagnostic: 'authored: input example ignored — could not be read as JSON' });
    expect(result).toHaveProperty('command');
    expect(result.descriptor).not.toHaveProperty('inputExample');
    expect(JSON.stringify(result)).not.toContain('Private author details');
  });

  it('reports a validator failure while checking an authored example', () => {
    const validation = createCommandValidation(() => ({ validate() { throw new Error('Private validator details'); } }));
    const inputSchema = { type: 'object', properties: {} };
    const result = validation.inspectCommand({ id: 'check', inputSchema, inputExample: { field: 'example' } });
    expect(result).toMatchObject({ exampleDiagnostic: 'check: input example ignored — input validator failed while checking the example' });
    if (!('command' in result)) throw new Error('Example validation should not disable calls.');
    expect(() => result.command.validate({})).toThrow('Private validator details');
    expect(JSON.stringify(result)).not.toContain('Private validator details');
  });

  it('omits an example rejected by a failing generator validation without accepting unchecked calls', () => {
    const validate = vi.fn(() => { throw new Error('Private validator details'); });
    const validation = createCommandValidation(() => ({ validate }));
    const inputSchema = { type: 'object', properties: {} };
    const checked = validation.compileCommandValidator({ id: 'check', inputSchema });
    expect(validate).toHaveBeenCalledOnce();
    expect(checked.descriptor).not.toHaveProperty('inputExample');
    expect(() => checked.validate({})).toThrow('Private validator details');
    expect(validate).toHaveBeenCalledTimes(2);
  });
});

it('names the first three bad fields and counts the rest, without received values', () => {
  const issues = ['/a', '/b', '/c', '/d', '/e'].map(path => ({ path, kind: 'missing' as const, schema: {}, receivedType: 'undefined' }));
  expect(commandIssueSummary({ issues })).toBe('Missing required field "/a". Missing required field "/b". Missing required field "/c". And 2 more.');
});

it('states the failed rule from the schema, without the rejected value', () => {
  const inputSchema = { type: 'object', properties: { limit: { type: 'integer', maximum: 100 }, name: { type: 'string', minLength: 3 } } };
  const validation = createCommandValidation(schema => new Validator(schema as object, '2020-12', false));
  const command = validation.compileCommandValidator({ id: 'list', inputSchema });
  const input = { limit: 987654, name: 'q' };
  const { issues } = buildCommandRecovery({ command, issues: command.validate(input), input });
  expect(commandIssueSummary({ issues })).toBe('Field "/limit" does not meet the input requirements: it must be at most 100. '
    + 'Field "/name" does not meet the input requirements: it needs a length of at least 3.');
  expect(JSON.stringify(issues)).not.toContain('987654');
});
