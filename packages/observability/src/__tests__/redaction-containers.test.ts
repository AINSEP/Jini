import { describe, expect, it } from 'vitest';
import { redactLocalText } from '../local-text.js';
import { redactJsonValue, redactText } from '../redaction.js';

describe('local redaction of values held in containers', () => {
  it.each([
    'password: ["made-up-one", "made-up-two"]',
    'password=[["made-up-one"], ["made-up-two"]]',
    'password={"old":"made-up-one","new":"made-up-two"}',
    '["cookie", "sid=made-up-one; theme=made-up-two"]',
    'cookie: ["sid=made-up-one", "theme=made-up-two"]',
  ])('masks every value in %s', (text) => {
    expect(redactText({ text })).not.toContain('made-up');
  });

  it.each([
    'cookie="sid=made-up-one; theme=made-up-two"',
    "document.cookie = 'sid=made-up-one; theme=made-up-two'",
    'headers { "cookie": "sid=made-up-one; theme=made-up-two" }',
    'session_cookie: "sid=made-up-one; theme=made-up-two"',
  ])('masks every pair of a quoted cookie string in %s', (text) => {
    expect(redactText({ text })).not.toContain('made-up');
  });

  it('keeps a quoted cookie setting that holds no pairs', () => {
    const text = 'cookie: "consent banner" and cookiePolicy="a=b"';
    expect(redactText({ text })).toBe(text);
  });

  it('masks lists and objects under a secret name in parsed data', () => {
    const value = { password: ['made-up-one', 'made-up-two'], secret: { next: 'made-up-three' } };
    expect(JSON.stringify(redactJsonValue({ value }))).not.toContain('made-up');
  });

  it('leaves ordinary lists and addresses readable', () => {
    const text = 'ids: ["run-1", "run-2"] for ada@example.com from /var/app';
    expect(redactText({ text })).toBe(text);
    expect(redactJsonValue({ value: { tokenUsage: { model: 'small' } } })).toEqual({ tokenUsage: { model: 'small' } });
  });
});

describe('lists of secrets with bare items or plural names', () => {
  it.each([
    'token=[abc111aaa, def222bbb]',
    'api_keys=[abc111aaa, def222bbb]',
    'secrets: [abc111aaa,def222bbb]',
    'passwords: ["abc111aaa","def222bbb"]',
    '{"api_keys":["abc111aaa","def222bbb"]}',
    'tokens=abc111aaa,def222bbb',
  ])('leaves no value readable in %s', text => {
    for (const masked of [redactText({ text }), redactLocalText({ text })]) {
      expect(masked).not.toContain('abc111aaa');
      expect(masked).not.toContain('def222bbb');
    }
  });

  it.each(['max_tokens: [100, 200]', 'tokens: [1, 2, 3]', 'tokens: 1500', 'tokens=10,20', 'stop_tokens=end,stop'])('keeps %s', text => {
    expect(redactText({ text })).toBe(text);
  });
});
