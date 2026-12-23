import { describe, expect, it } from 'vitest';

import { redactErrorText, redactSecrets, redactThrownText, thrownMessages } from '../redaction.js';

// Built at runtime; no credential literal enters the repository.
const key = ['sk', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
const bearer = 'abc123'.repeat(4);

describe('redactErrorText hides', () => {
  it.each([
    { input: 'login failed: password=madeup-value', hidden: 'madeup-value', expected: 'login failed: password=[REDACTED:labeled_secret]' },
    { input: `401 from provider, key ${key}`, hidden: key, expected: '401 from provider, key [REDACTED:sk_key]' },
    { input: `Authorization: Bearer ${bearer}`, hidden: bearer, expected: 'Authorization: Bearer [REDACTED:bearer_token]' },
    { input: 'connect postgres://app:madeup-pw@db.example.com/main', hidden: 'madeup-pw', expected: 'connect postgres://[REDACTED:url_credentials]@db.example.com/main' },
    { input: 'no user person@example.com', hidden: 'person@example.com', expected: 'no user [REDACTED:email]' },
    { input: 'call (415) 555-2671 back', hidden: '555-2671', expected: 'call [REDACTED:phone] back' },
    { input: 'sms to 4155552671 failed', hidden: '4155552671', expected: 'sms to [REDACTED:phone] failed' },
    { input: 'sms to 2000000000 failed', hidden: '2000000000', expected: 'sms to [REDACTED:phone] failed' },
    { input: 'sms to +1700000000 failed', hidden: '1700000000', expected: 'sms to +[REDACTED:phone] failed' },
  ])('$input', ({ input, hidden, expected }) => {
    const masked = redactErrorText({ text: input });
    expect(masked).not.toContain(hidden);
    expect(masked).toBe(expected);
  });

  it('a secret the host names', () => {
    expect(redactErrorText({ text: 'code orchid-lantern refused' }, { exactSecrets: ['orchid-lantern'] }))
      .toBe('code [REDACTED:exact_secret] refused');
  });

  it.each([
    { input: 'at run (/Users/alice/app/index.js:10:5)', expected: 'at run (~/app/index.js:10:5)' },
    { input: 'at /home/bob/app/index.js:10:5', expected: 'at ~/app/index.js:10:5' },
    { input: 'at file:///Users/alice/app/a.mjs:1:2', expected: 'at file://~/app/a.mjs:1:2' },
    { input: 'at C:\\Users\\Carol Jones\\app\\main.js:3:1', expected: 'at ~\\app\\main.js:3:1' },
    { input: '{"path":"C:\\\\Users\\\\carol\\\\a.txt"}', expected: '{"path":"~\\\\a.txt"}' },
    { input: 'open /mnt/c/Users/carol/a.txt', expected: 'open ~/a.txt' },
    { input: 'open /System/Volumes/Data/Users/alice/a.txt', expected: 'open ~/a.txt' },
    { input: 'at /var/home/bob/app/index.js:10:5', expected: 'at ~/app/index.js:10:5' },
    { input: 'at /export/home/bob/app/index.js:10:5', expected: 'at ~/app/index.js:10:5' },
    { input: 'open /Volumes/Second Disk/Users/alice/a.txt', expected: 'open ~/a.txt' },
  ])('the user folder in $input', ({ input, expected }) => {
    expect(redactErrorText({ text: input })).toBe(expected);
  });

  it.each([
    { homeDir: '/var/lib/tenants/dana', input: 'at /var/lib/tenants/dana/x.js:1', expected: 'at ~/x.js:1' },
    { homeDir: 'D:\\Profiles\\Dana Fox', input: 'at D:/Profiles/Dana%20Fox/x.js:1', expected: 'at ~/x.js:1' },
    { homeDir: '/root', input: 'at /root/x.js and /rootfs/y.js', expected: 'at ~/x.js and /rootfs/y.js' },
    { homeDir: '/', input: 'at /srv/x.js', expected: 'at /srv/x.js' },
    { homeDir: '/root', input: 'at /srv/root/x.js and file:///root/y.js', expected: 'at /srv/root/x.js and file://~/y.js' },
    { homeDir: '/srv/people/dana', input: 'at /mnt/disk/srv/people/dana/x.js', expected: 'at /mnt/disk~/x.js' },
  ])('the home folder the host passes: $homeDir', ({ homeDir, input, expected }) => {
    expect(redactErrorText({ text: input }, { homeDir })).toBe(expected);
  });
});

describe('redactErrorText keeps', () => {
  it.each([
    'expired at 1700000000',
    'expired at 1700000000000',
    'written at 1700000000004',
    'order 48213 row 123456789 failed',
    'run 550e8400-e29b-41d4-a716-446655440000 aborted',
    'ENOENT ERR_MODULE_NOT_FOUND SQLITE_BUSY',
    'at load (/srv/app/dist/store.js:118:24)',
    'at node_modules/.pnpm/pkg@1.2.3/node_modules/pkg/index.js:4:2',
    'GET https://example.com/home/page returned 500',
    'GET https://example.com/var/home/page returned 500',
    'GET /users/42 returned 404',
  ])('%s', (input) => {
    expect(redactErrorText({ text: input })).toBe(input);
  });

  it('epoch times under the shared rules too', () => {
    const input = 'at 1700000000 and 1700000000004';
    expect(redactSecrets({ input })).toBe(input);
    expect(redactSecrets({ input }, { policy: 'aggressive' })).toBe(input);
  });
});

describe('redactErrorText limits', () => {
  it('cuts long input', () => {
    expect(redactErrorText({ text: 'word '.repeat(40_000) }).length).toBeLessThanOrEqual(65_536);
  });

  it('returns a note instead of throwing or returning unmasked input', () => {
    expect(redactErrorText({ text: undefined as unknown as string })).toBe('[unreadable]');
  });
});

describe('redactThrownText keeps what a failure was caused by', () => {
  it('adds the causes and members to the stack, masked, and visits a cycle once', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED for person@example.com'), { code: 'ECONNREFUSED' });
    const group = new AggregateError([refused, 'second address'], 'no address answered', { cause: refused });
    const error = new TypeError('fetch failed', { cause: group });
    Object.assign(refused, { cause: error });

    const { message, stack } = redactThrownText({ error });
    expect(message).toBe('fetch failed');
    expect(stack).toContain('Caused by: AggregateError: no address answered');
    expect(stack).toContain('connect ECONNREFUSED for [REDACTED:email]');
    expect(stack?.match(/connect ECONNREFUSED/g)).toHaveLength(1);
    expect(stack).toContain('Member 2: second address');
    expect(redactThrownText({ error }, { causes: false }).stack).not.toContain('Caused by');
    expect(thrownMessages({ error })).toContain('Caused by: no address answered');
  });
});

describe('a brace placeholder after a secret label', () => {
  it('stays as written when it is only a name', () => {
    for (const text of ['login failed: password={pwd}', 'set password={pwd}, then retry', 'url password={user_pwd}).'])
      expect(redactErrorText({ text })).toBe(text);
  });

  it('is masked when it could be a value', () => {
    for (const value of ['{hunter2}', '{pwd}rest', '{pwd},more', '"{pwd}"'])
      expect(redactErrorText({ text: `password=${value}` })).toContain('[REDACTED:labeled_secret]');
  });
});
