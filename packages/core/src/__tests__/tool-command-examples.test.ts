import { describe, expect, it } from 'vitest';
import { validatedExampleCandidate } from '../tool-command-examples.js';

function safe({ schema, preferred }: { schema: unknown; preferred?: unknown }) {
  // Even a permissive schema validator cannot make an invented consequential example safe.
  return validatedExampleCandidate({ schema, preferred, validator: { validate: () => ({ valid: true }) }, generationPolicy: 'safe' });
}

describe('safe command example generation', () => {
  it.each([
    { key: 'unitPrice', hint: { type: 'number', minimum: 1 } },
    { key: 'value', hint: { type: 'integer', description: 'An amount in cents.' } },
    { key: 'shipping_currency', hint: { type: 'string', pattern: '^[A-Z]{3}$' } },
    { key: 'returnUrl', hint: { type: 'string' } },
    { key: 'value', hint: { type: 'string', format: 'uri-reference' } },
    { key: 'value', hint: { type: 'string', pattern: '^https://example.com$' } },
    { key: 'sourceLink', hint: { type: 'string' } },
    { key: 'orderId', hint: { type: 'integer', minimum: 1 } },
    { key: 'value', hint: { type: 'string', format: 'uuid' } },
    { key: 'value', hint: { type: 'string', obtainFrom: 'list_orders' } },
    { key: 'value', hint: { type: 'string', title: 'Spreadsheet ID' } },
  ])('does not invent a required $key with $hint', ({ key, hint }) => {
    expect(safe({ schema: { type: 'object', required: [key], properties: { [key]: hint } } })).toBeUndefined();
  });

  it('omits optional consequential fields while retaining required safe fields', () => {
    const properties = { query: { type: 'string' }, limit: { type: 'integer', minimum: 1 },
      refundAmount: { type: 'number' }, redirectUri: { type: 'string' }, accountId: { type: 'string' } };
    const schema = { type: 'object', properties, required: ['query', 'limit'] };
    expect(safe({ schema })).toEqual({ query: 'example', limit: 1 });
  });

  it('does not hide an unresolved nested or array item value by serializing it away', () => {
    const details = { type: 'object', properties: { payment: { type: 'object', required: ['amount'], properties: {
      amount: { type: 'integer' },
    } } }, required: ['payment'] };
    expect(safe({ schema: { type: 'object', required: ['details'], properties: { details } } })).toBeUndefined();

    const items = { $ref: '#/$defs/Entry' };
    const list = { type: 'array', minItems: 1, items };
    const definitions = { Entry: { type: 'object', required: ['connectionRef'], properties: { connectionRef: { type: 'string' } } } };
    expect(safe({ schema: { ...list, $defs: definitions } })).toBeUndefined();
    expect(safe({ schema: { ...list, minItems: 0, $defs: definitions } })).toEqual([]);
  });

  it('accepts authored examples and approved schema values rather than inventing alternatives', () => {
    const schema = { type: 'object', required: ['price', 'targetUrl', 'recordId'], properties: {
      price: { type: 'integer', default: 42 }, targetUrl: { type: 'string', const: 'https://example.com/approved' },
      recordId: { type: 'string', enum: ['approved-record'] },
    } };
    const approved = { targetUrl: 'https://example.com/approved', recordId: 'approved-record' };
    const authored = { ...approved, price: 17 };
    const validator = { validate(value: unknown) {
      const fields = value as Partial<typeof authored>;
      return { valid: Number.isInteger(fields.price) && fields.targetUrl === approved.targetUrl && fields.recordId === approved.recordId };
    } };
    const options = { schema, validator, generationPolicy: 'safe' } as const;
    expect(validatedExampleCandidate({ ...options, preferred: authored })).toEqual(authored);
    expect(validatedExampleCandidate({ ...options, schema: { ...schema, examples: [authored] } })).toEqual(authored);
    expect(validatedExampleCandidate(options)).toEqual({ ...approved, price: 42 });
  });
});
