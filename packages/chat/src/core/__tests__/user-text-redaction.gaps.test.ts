import { describe, expect, it } from 'vitest';
import { redactUserMessage, redactUserText } from '../user-text-redaction.js';

describe('redactUserText', () => {
  it('removes quoted values inside brackets, keeping placeholders and signed links', () => {
    const input = 'password={"correct horse"} apiKey={ "abc123def456" } token=["aaaa1111","bbbb2222"]';
    expect(redactUserText({ text: input })).toMatchObject({
      text: 'password={"[token removed]"} apiKey={ "[token removed]" } token=["[token removed]","[token removed]"]',
      secretRedacted: true, count: 4,
    });
    const kept = 'password={"{pwd}"} https://x.test/a?X-Amz-Signature=3f9c2a7d4b1e8c6a5d0f9e2b7c4a1d8e '
      + 'key=3f9c2a7d4b1e8c6a5d0f9e2b7c4a1d8e';
    expect(redactUserText({ text: kept }).text).toBe(kept);
  });

  it('still removes Slack tokens through the shared base rules', () => {
    const token = 'xox' + 'p-' + 'abcdefghijklmnopqrstu';
    const result = redactUserText({ text: `use ${token} please` });
    expect(result.text).not.toContain(token);
    expect(result.count).toBe(1);
    expect(result.secretRedacted).toBe(true);
  });

  // The shared base rule refuses a token preceded by `-`, and the entropy fallback exempts URLs, so a
  // hyphen-prefixed Slack token inside a URL is only caught by chat's own rule.
  const slackLike = (prefix: string) => 'xox' + prefix + '-' + '123456789012-123456789012-' + 'abcdefghijklmnopqrstuvwx';
  for (const [name, text, token] of [
    ['a URL path', 'see https://example.test/-' + slackLike('b') + ' now', slackLike('b')],
    ['a URL query value', 'open https://example.test/a?t=-' + slackLike('p') + '&x=1', slackLike('p')],
  ] as const) it('removes a hyphen-prefixed Slack token inside ' + name, () => {
    const result = redactUserText({ text });
    expect(result.text).not.toContain('xox');
    expect(result.text).not.toContain('abcdefghijklmnopqrstuvwx');
    expect(result.text).toBe(text.replace(token, '[token removed]'));
    expect(result).toMatchObject({ secretRedacted: true, count: 1 });
    const signals: unknown[] = [];
    const prepared = redactUserMessage({ message: { role: 'user', content: text } }, { onSecretRedacted: signal => signals.push(signal) });
    expect(prepared.message.content).not.toContain(token);
    expect(signals).toEqual([{ secretRedacted: true, count: 1 }]);
  });

  it.each([
    ['X-Custom: Basic fixture', 'X-Custom: Basic [token removed]'],
    ['Bearer token.fixture', 'Bearer [token removed]'],
    [String.raw`{"X-Custom":"Digest username=\"fixture user\", nonce=\"fixture nonce\""}`,
      '{"X-Custom":"Digest [token removed]"}'],
    ['https://example.test/#activation_code=fixture&next=1', 'https://example.test/#activation_code=[token removed]&next=1'],
    ['https://fixture-user@example.test/path', 'https://[token removed]@example.test/path'],
  ])('masks the complete credential in %s', (text, safe) => {
    expect(redactUserText({ text })).toEqual({ text: safe, secretRedacted: true, count: 1 });
    expect(redactUserText({ text: safe })).toEqual({ text: safe, secretRedacted: false, count: 0 });
  });

  it.each(['AKIA', 'ASIA'])('requires an identifier boundary for a fixed-length vendor key with prefix %s', prefix => {
    const key = prefix + 'A1B2C3D4E5F6G7H8';
    const identifier = `prefix_${key}_suffix`;
    expect(redactUserText({ text: identifier })).toEqual({ text: identifier, secretRedacted: false, count: 0 });
    expect(redactUserText({ text: `use ${key}` }).text).toBe('use [token removed]');
  });

  it('scans many unfinished markers and an existing marker without repeatedly searching their suffixes', () => {
    const prefix = '[REDACTED:'.repeat(20_000);
    const text = prefix + '[REDACTED:api_key] ' + 'chat_literal_' + '_'.repeat(8_000);
    expect(redactUserText({ text })).toEqual({ text, secretRedacted: false, count: 0 });
  });

  it('keeps prose that happens to contain its internal marker prefix and an existing removal marker', () => {
    const text = 'see chat_literal_ and chat_literal__ beside [REDACTED:api_key] here';
    expect(redactUserText({ text })).toEqual({ text, secretRedacted: false, count: 0 });
  });
});
