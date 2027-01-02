import { describe, expect, it } from 'vitest';
import { redactOutboundError, redactOutboundUrl } from '../redaction.js';

describe('redactOutboundUrl', () => {
  it.each([
    ['http://127.0.0.1:4310', 'http://127.0.0.1:4310'],
    ['http://127.9.8.7/', 'http://127.9.8.7'],
    ['http://[::1]:3000/a', 'http://[::1]:3000'],
    ['http://localhost:3000/a#b', 'http://localhost:3000'],
    ['http://me:hunter2@127.0.0.1:4310/private?token=abc#d', 'http://127.0.0.1:4310'],
    ['https://me:hunter2@api.test:8443/hook/private?token=abc', 'https://api.test:8443'],
    ['http://192.0.2.1:80/private', 'http://[REDACTED:ipv4]'],
    ['http://10.0.0.5:8080/private', 'http://[REDACTED:ipv4]:8080'],
    ['not a url', 'not a url'],
    ['/relative?password=hunter2hunter2', '/relative?password=[REDACTED:labeled_secret]'],
  ])('%s becomes %s', (url, stored) => {
    expect(redactOutboundUrl({ url })).toBe(stored);
  });

  it('does not take a name that only looks like loopback for one', () => {
    expect(redactOutboundUrl({ url: 'http://127.0.0.1.example.com/a' })).not.toContain('127.0.0.1');
  });
});

describe('redactOutboundError', () => {
  it.each([
    ['127.0.0.1: TypeError', '127.0.0.1: TypeError'],
    ['[::1]: HTTP 500', '[::1]: HTTP 500'],
    ['192.0.2.1: TypeError', '[REDACTED:ipv4]: TypeError'],
    ['127.0.0.1: sent to 192.0.2.1', '127.0.0.1: sent to [REDACTED:ipv4]'],
    ['TypeError', 'TypeError'],
  ])('%s becomes %s', (error, stored) => {
    expect(redactOutboundError({ error })).toBe(stored);
  });
});
