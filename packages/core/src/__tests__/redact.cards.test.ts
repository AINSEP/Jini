import { describe, expect, it } from 'vitest';
import { redactSecrets, redactValue } from '../redact.js';
import { redactSecretsInTurns, redactValueInTurns } from '../redaction-turns.js';

const options = { redactPii: false, redactCards: true };
const mask = '[REDACTED:credit_card]';
const visa = '4111111111111111';
const contact = 'person@example.com +1 (415) 555-1234';
const uuid = 'a1111111-4111-4111-8111-411111111111';

describe('payment-card redaction', () => {
  it('masks formatted and plain cards while keeping contacts and identifiers readable', () => {
    const input = `spaced 4111 1111 1111 1111, dashed 4111-1111-1111-1111, plain ${visa}. ${contact} ${uuid}`;
    expect(redactSecrets({ input }, options)).toBe(`spaced ${mask}, dashed ${mask}, plain ${mask}. ${contact} ${uuid}`);
  });

  it('requires a network, checksum, and standalone number', () => {
    const cards = ['2221000000000009', '2720000000000005', '378282246310005',
      '6011111111111117', '30569309025904', '3530111333300000'];
    expect(redactSecrets({ input: cards.join(', ') }, options)).toBe(cards.map(() => mask).join(', '));
    const ordinary = ['4111111111111112', '9111111111111110', '2220000000000000',
      `a-${visa}-e`, `0x${visa}`, `${visa}9999`, `${visa}@example.com`, `${visa}+billing@example.com`].join(', ');
    expect(redactSecrets({ input: ordinary }, options)).toBe(ordinary);
  });

  it('uses field names for identifiers and numeric values in both structured and serialized results', async () => {
    const value = {
      id: visa, recordId: visa, externalID: visa, external_id: visa, numericId: Number(visa), count: Number(visa),
      ids: [Number(visa)], cardNumber: Number(visa), debit_card: 12345, payment: visa, uuid,
    };
    const expected = { ...value, cardNumber: mask, payment: mask };
    expect(redactValue({ value }, options)).toEqual(expected);
    expect(await redactValueInTurns({ value }, { ...options, turn: async () => {} })).toEqual(expected);
    const input = JSON.stringify(value, null, 2);
    expect(redactSecrets({ input }, options)).toBe(JSON.stringify(expected, null, 2));
    expect(await redactSecretsInTurns({ input }, {
      ...options, windowChars: 32, marginChars: 8, turn: async () => {},
    })).toBe(JSON.stringify(expected, null, 2));
  });

  it('keeps exact-only literal', () => {
    const input = `${visa} example-secret`;
    expect(redactSecrets({ input }, { ...options, policy: 'exact-only', exactSecrets: ['example-secret'] }))
      .toBe(`${visa} [REDACTED:exact_secret]`);
  });
});
