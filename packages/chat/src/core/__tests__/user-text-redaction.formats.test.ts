import { describe, expect, it } from 'vitest';
import { formatFormAnswers } from '../question-form/format.js';
import { redactUserText } from '../user-text-redaction.js';

describe('credential forms in chat text', () => {
  it.each([
    'passphrase: made-up-passphrase', 'client_key: made-up-client-value', 'secretKey: made-up-secret-value',
    '{"passcode":"made-up-code"}',
    '//ada:made-up-pw@example.test', 'redis://:made-up-pw@localhost', 'postgres://ada:made-up/pw@db:5432/app',
    'https://ada:made-up#pw@example.test/repo', 'https:\\/\\/ada:made-up-pw@example.test',
    'https%3A%2F%2Fada%3Amade-up-pw%40example.test',
    'key_sk-made-up-0123456789abcdef', 'MYKEY_ghp_madeupmadeupmadeupmadeupmadeup012345',
  ])('masks %s', (text) => {
    expect(redactUserText({ text }).secretRedacted).toBe(true);
    expect(redactUserText({ text }).text).not.toMatch(/made-?up/);
  });

  it('keeps an address whose label only mentions a credential', () => {
    for (const label of ['Email for your password reset', 'Email for your password']) {
      const form = { id: 'f', title: 't', questions: [{ id: 'contact', label, type: 'text' as const }] };
      expect(formatFormAnswers({ form, answers: { contact: 'ada@example.test' } })).toContain('ada@example.test');
    }
  });

  it('reads a long dashed run in linear time', () => {
    const started = performance.now();
    redactUserText({ text: 'x-'.repeat(20_000) });
    // The unbounded header name took seconds on this input.
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
