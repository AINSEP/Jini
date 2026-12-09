import { describe, expect, it } from 'vitest';
import { batchDescriptorFor } from '@jini-ai/core';
import { validatedExampleCandidate } from '@jini-ai/core/tool-command-validation';
import { compileToolSchema } from '../command-validation.js';

const exampleUuid = '00000000-0000-4000-8000-000000000000';

describe('validated command examples', () => {
  it('requires an authored candidate for required email, URL and post ID fields', () => {
    const schema = { type: 'object', required: ['email', 'url', 'postId'], properties: {
      email: { type: 'string', format: 'email' }, url: { type: 'string', format: 'uri' }, postId: { type: 'string', pattern: '^post-[0-9]{4}$' },
    } } as const;
    const validator = compileToolSchema({ schema });
    expect(validatedExampleCandidate({ schema, validator })).toBeUndefined();
    const preferred = { email: 'author@example.test', url: 'https://example.test/current', postId: 'post-1234' };
    expect(validatedExampleCandidate({ schema, validator, preferred })).toEqual(preferred);
    expect(validator.validate(preferred).valid).toBe(true);
  });
  it.each([
    [{ type: 'string', format: 'email' }, 'author@example.test'],
    [{ type: 'string', format: 'uri' }, 'https://example.test/current'],
    [{ type: 'string', format: 'uuid' }, exampleUuid],
    [{ type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' }, exampleUuid],
  ])('does not synthesize a consequential scalar for %j', (schema, preferred) => {
    const validator = compileToolSchema({ schema });
    expect(validatedExampleCandidate({ schema, validator })).toBeUndefined();
    expect(validatedExampleCandidate({ schema, validator, preferred })).toBe(preferred);
  });

  it.each([
    [{ type: 'string', pattern: '^code-[A-Z]{4}$' }, 'code-AAAA'],
    [{ type: 'string', pattern: '^fixed-code$' }, 'fixed-code'],
  ])('generates a safe valid scalar for %j', (schema, expected) => {
    const validator = compileToolSchema({ schema });
    expect(validatedExampleCandidate({ schema, validator })).toBe(expected);
  });

  it('uses satisfying host hints and rejects invalid ones before falling back', () => {
    const schema = { type: 'string', pattern: '^[0-9]{4}$' } as const;
    const validator = compileToolSchema({ schema });
    expect(validatedExampleCandidate({ schema, validator, preferred: '2468' })).toBe('2468');
    expect(validatedExampleCandidate({ schema, validator, preferred: 'not-a-code' })).toBe('0000');
  });

  it('returns only an independently validated wire value, or undefined', () => {
    const schema = { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } as const;
    const candidate = { id: 'sample', omitted: undefined };
    const validator = { validate(value: unknown) { return { valid: JSON.stringify(value) === '{"id":"sample"}' }; } };
    expect(validatedExampleCandidate({ schema, validator, preferred: candidate })).toEqual({ id: 'sample' });
    expect(validatedExampleCandidate({ schema, validator: { validate: () => ({ valid: false }) } })).toBeUndefined();
  });
});

it('generates a usable single-call example for a stock batch descriptor', () => {
  const descriptor = { id: 'fixture.write', inputSchema: { type: 'object', additionalProperties: false,
    required: ['title'], properties: { title: { type: 'string' } },
  } };
  const { inputSchema: schema } = batchDescriptorFor({ descriptor, tool: { toolId: descriptor.id } });
  const validator = compileToolSchema({ schema });
  expect(validatedExampleCandidate({ schema, validator })).toEqual({ title: 'example' });
});
