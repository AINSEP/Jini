import { describe, expect, it } from 'vitest';
import {
  redactCardNumbers, redactCreditCardsWithCounts, redactSecrets, redactStandaloneCardNumbers, redactValue,
} from '../redact.js';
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

  it('keeps the public card-only helpers on their Luhn-only rule', () => {
    const input = `a-${visa} ref 9111111111111110`;
    const redacted = `a-${mask} ref ${mask}`;
    expect(redactCardNumbers({ input })).toBe(redacted);
    expect(redactCreditCardsWithCounts({ input })).toEqual({ redacted, counts: { credit_card: 2 } });
    expect(redactStandaloneCardNumbers({ input })).toBe(input);
  });

  it('masks a card followed by a space and its expiry or security code', () => {
    const cases: [string, string][] = [
      ['4111 1111 1111 1111 12/27', `${mask} 12/27`],
      ['4111-1111-1111-1111 01/2027.', `${mask} 01/2027.`],
      [`${visa} 123`, `${mask} 123`],
      ['378282246310005 1234, then', `${mask} 1234, then`],
      [`${visa} 12/27 123`, `${mask} 12/27 123`],
      [`${visa} 123 12/27`, `${mask} 123 12/27`],
      ['4111111111111111110 12/27', `${mask} 12/27`],
      [`${visa} 123 and 5555555555554444 12/27`, `${mask} 123 and ${mask} 12/27`],
    ];
    for (const [input, expected] of cases) {
      expect(redactStandaloneCardNumbers({ input })).toBe(expected);
      expect(redactSecrets({ input }, options)).toBe(expected);
    }
  });

  it('keeps ids and ordinary digit runs that only resemble a card with its details', () => {
    const ordinary = ['4111111111111112 12/27', '9111111111111110 123', `a-${visa} 123`, `id_${visa} 12/27`,
      `${visa} 12345`, `${visa} 123 456`, `${visa} 123-e`, `${visa} 13/27`, `${visa} 12/277`].join(', ');
    expect(redactStandaloneCardNumbers({ input: ordinary })).toBe(ordinary);
    expect(redactSecrets({ input: ordinary }, options)).toBe(ordinary);
  });

  it('masks a card in a very long JSON string without overflowing', () => {
    const input = JSON.stringify({ blob: 'a'.repeat(13_000_000), note: `card ${visa}` });
    for (const output of [redactStandaloneCardNumbers({ input }), redactSecrets({ input }, options)]) {
      expect(output.length).toBe(input.length - visa.length + mask.length);
      const tail = `","note":"card ${mask}"}`;
      expect(output.slice(-tail.length)).toBe(tail);
    }
  }, 30_000);

  it('keeps exact-only literal', () => {
    const input = `${visa} example-secret`;
    expect(redactSecrets({ input }, { ...options, policy: 'exact-only', exactSecrets: ['example-secret'] }))
      .toBe(`${visa} [REDACTED:exact_secret]`);
  });
});

it('uses the same card-only policy for the alias in text, records and windowed reads', async () => {
  const policy = { redactPii: 'cards-only', cardMatching: 'network' } as const;
  const value = { externalID: visa, cardNumber: visa, contact, note: '9111111111111110' };
  const input = JSON.stringify(value);
  expect(redactSecrets({ input }, policy)).toBe(redactSecrets({ input }, options));
  expect(redactValue({ value }, policy)).toEqual(redactValue({ value }, options));
  const turn = async () => {};
  expect(await redactValueInTurns({ value }, { ...policy, turn })).toEqual(redactValue({ value }, options));
  expect(await redactSecretsInTurns({ input }, { ...policy, turn })).toBe(redactSecrets({ input }, options));
});

it('keeps the existing cards-only matching', async () => {
  const input = '6200000000000005';
  const value = { note: input };
  const policy = { redactPii: 'cards-only' } as const;
  const turn = async () => {};
  expect.soft(redactSecrets({ input }, policy)).toBe(mask);
  expect.soft(redactValue({ value }, policy)).toEqual({ note: mask });
  expect.soft(await redactSecretsInTurns({ input }, { ...policy, turn, windowChars: 8 })).toBe(mask);
  expect.soft(await redactValueInTurns({ value }, { ...policy, turn })).toEqual({ note: mask });
  expect(redactSecrets({ input }, options)).toBe(input);
});
