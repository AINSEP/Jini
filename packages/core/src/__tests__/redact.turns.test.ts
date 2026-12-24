/**
 * @fileoverview `redactSecretsInTurns` masks what `redactSecrets` masks in one go, wherever a value
 * falls against the edge of a window.
 */
import { describe, expect, it } from 'vitest';
import { redactSecrets, redactValue } from '../redact.js';
import { redactSecretsInTurns, redactValueInTurns } from '../redaction-turns.js';

// Built at run time, so no line of this file reads as a key.
const KEY_LINE = `${'MIIEowIBAAKCAQEA'}${'q8Zr4kPwTn2LmXv7'.repeat(3)}\n`;
const PEM_LABEL = ['PRIVATE', 'KEY'].join(' ');
const WHOLE_KEY = `-----BEGIN RSA ${PEM_LABEL}-----\n${KEY_LINE.repeat(12)}-----END RSA ${PEM_LABEL}-----`;
const CUT_KEY = `-----BEGIN ${PEM_LABEL}-----\n${KEY_LINE.repeat(6)}`;

const VALUES = [
  WHOLE_KEY,
  CUT_KEY,
  'password=hunter2xyz',
  'password="correct horse battery staple"',
  'password:\n  hunter2xyz',
  `Cookie: a=1; session=${'z'.repeat(400)}`,
  'https://user:p4ss@example.com/x',
  '{\\"password\\":\\"hunter2xyz\\"}',
  'authorization: Bearer abcdefghijklmnop1234',
  `line\\nsk-${'a1'.repeat(20)}`,
  'mail someone@example.com now',
  'card 4111 1111 1111 1111',
];

/** The value twice in ordinary text, the first one `shift` characters further along. */
function textWith({ value, shift, gap }: { value: string; shift: number; gap: string }): string {
  const filler = `ordinary words with nothing in them${gap}`;
  return `${filler.repeat(4)}${'p'.repeat(shift)}${gap}${value}${gap}${filler.repeat(12)}${value}\n`;
}

// Resolves at once: a timer per window adds up to seconds over the many texts below.
const turn = () => Promise.resolve();

describe('redactSecretsInTurns', () => {
  it.each(['\n', ' '])('matches one pass with each value moved across window edges, gap %j', async (gap) => {
    for (const value of VALUES) {
      for (let shift = 0; shift < 100; shift += 7) {
        const input = textWith({ value, shift, gap });
        const turned = await redactSecretsInTurns({ input }, { turn, windowChars: 100, marginChars: 300 });
        expect(turned).toBe(redactSecrets({ input }));
      }
    }
  });

  it('reads further when a value is longer than the margin', async () => {
    const input = `start\nCookie: session=${'z'.repeat(5000)}\nend ${'word '.repeat(400)}`;
    const turned = await redactSecretsInTurns({ input }, { turn, windowChars: 200, marginChars: 100 });
    expect(turned).toBe(redactSecrets({ input }));
    expect(turned).not.toContain('zzzz');
  });

  it('gives the event loop a turn between windows', async () => {
    let turned = false;
    setTimeout(() => { turned = true; }, 0);
    const timerTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    await redactSecretsInTurns({ input: 'word\n'.repeat(100) }, { turn: timerTurn, windowChars: 50 });
    expect(turned).toBe(true);
  });
});

describe('redactValueInTurns', () => {
  const records = Array.from({ length: 400 }, (_, index) => ({ id: `task-${index}`, password: 'hunter2xyz', note: `mail a${index}@example.com` }));

  it('gives what redactValue gives, long texts and field names included', async () => {
    const value = { records, log: `${'ordinary words\n'.repeat(12_000)}password=hunter2xyz\n`, 'someone@example.com': 1 };
    const turned = await redactValueInTurns({ value }, { turn, redactPii: true });
    expect(turned).toEqual(redactValue({ value }, { redactPii: true }));
    expect(JSON.stringify(turned)).not.toContain('hunter2xyz');
  });

  it('gives no raw value back when the value has no JSON form', async () => {
    const value = { toJSON: () => { throw new Error('password=hunter2xyz'); } };
    expect(await redactValueInTurns({ value }, { turn })).toBe('[Unserializable]');
  });
});
