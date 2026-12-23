import { describe, expect, it } from 'vitest';
import { redactSecretShapes } from '@jini-ai/observability/redaction/secrets-only';
import { buildTranscript } from '../transcript.js';
import { guardUserText, redactUserMessage, redactUserText } from '../user-text-redaction.js';

const secret = ['fixture', 'credential', '73'].join('-');

describe('JB03 chat text and diagnostic credential policy', () => {
  it.each([
    'TokenBearer authentication remains supported',
    'Password: (skipped)\nEmail: owner@example.test',
    'password: must be at least 8 characters',
    'https://example.test/?zipcode=90210&error_code=not_found&page=2',
    '/Users/alex/Client Work/CustomerPortal2026ProductionSourceFilesAndDocuments',
    String.raw`C:\Users\Alex\Client Work\CustomerPortal2026ProductionSourceFilesAndDocuments`,
  ])('keeps paths, labels and prose without a removed-key notice: %s', text => {
    expect(redactSecretShapes({ text, policy: {} })).toEqual({ text, redactions: 0 });
    expect(redactUserText({ text })).toEqual({ text, secretRedacted: false, count: 0 });
    expect(guardUserText({ text }, { modelNote: 'Rotate a removed key.' })).toBe(text);
  });

  it.each([
    ...['X-Custom-Auth', 'X-Service-Token', 'X-Service-Key'].map(header => ({
      text: `${header}: ${secret}`, safe: `${header}: [token removed]`,
    })),
    { text: `Authorization: Digest username="${secret}", nonce="private nonce", response="response-value"`,
      safe: 'Authorization: Digest [token removed]' },
    { text: `https://example.test/?activation_code=${secret}&page=2`,
      safe: 'https://example.test/?activation_code=[token removed]&page=2' },
  ])('masks credentials before storage and model replay: $text', ({ text, safe }) => {
    expect(redactSecretShapes({ text, policy: {} }).text).not.toContain(secret);
    expect(redactUserText({ text })).toEqual({ text: safe, secretRedacted: true, count: 1 });
    const signals: unknown[] = [];
    const prepared = redactUserMessage({ message: { id: 'user', role: 'user', content: text } }, {
      onSecretRedacted: signal => signals.push(signal),
    });
    expect(prepared.message.content).toBe(safe);
    expect(signals).toEqual([{ secretRedacted: true, count: 1 }]);
    expect(buildTranscript({ history: [{ id: 'user', role: 'user', content: text }] })).toBe(`## user\n${safe}`);
    expect(redactUserText({ text: safe })).toEqual({ text: safe, secretRedacted: false, count: 0 });
  });
});

describe('JB03 user-supplied redaction markers', () => {
  it.each(['sk-' + 'Ab3'.repeat(12), 'password=short'])(
    'does not let an arbitrary marker hide a credential: %s', credential => {
      const text = `Example [REDACTED:${credential}] suffix`;
      const safe = 'Example [token removed] suffix';
      expect(redactUserText({ text })).toEqual({ text: safe, secretRedacted: true, count: 1 });
      expect(redactUserMessage({ message: { role: 'user', content: text } }).message.content).toBe(safe);
      expect(buildTranscript({ history: [{ id: 'user', role: 'user', content: text }] })).toBe(`## user\n${safe}`);
    },
  );

  it('preserves harmless existing markers without a new notice', () => {
    const text = '[REDACTED:api_key] [REDACTED:credential] [token removed]';
    expect(redactUserText({ text })).toEqual({ text, secretRedacted: false, count: 0 });
  });
});
