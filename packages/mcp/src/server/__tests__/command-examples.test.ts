import { describe, expect, it } from 'vitest';
import { validatedExampleCandidate } from '@jini-ai/core/tool-command-validation';
import { compileToolSchema } from '../command-validation.js';

const exampleUuid = '00000000-0000-4000-8000-000000000000';

describe('validated command examples', () => {
  it('builds nested candidates that satisfy email, URI and pattern constraints together', () => {
    const schema = { type: 'object', required: ['email', 'url', 'postId'], properties: {
      email: { type: 'string', format: 'email' }, url: { type: 'string', format: 'uri' }, postId: { type: 'string', pattern: '^post-[0-9]{4}$' },
    } } as const;
    const validator = compileToolSchema({ schema });
    const candidate = validatedExampleCandidate({ schema, validator });
    expect(candidate).toEqual({ email: 'person@example.com', url: 'https://example.com/', postId: 'post-0000' });
    expect(validator.validate(candidate).valid).toBe(true);
  });
  it.each([
    [{ type: 'string', format: 'email' }, 'person@example.com'],
    [{ type: 'string', format: 'uri' }, 'https://example.com/'],
    [{ type: 'string', format: 'uuid' }, exampleUuid],
    [{ type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' }, exampleUuid],
    [{ type: 'string', pattern: '^post-[A-Z]{4}$' }, 'post-AAAA'],
    [{ type: 'string', pattern: '^host-id$' }, 'host-id'],
  ])('generates a safe valid value for %j', (schema, expected) => {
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
