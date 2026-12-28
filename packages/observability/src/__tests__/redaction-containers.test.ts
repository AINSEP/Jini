import { describe, expect, it } from 'vitest';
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
