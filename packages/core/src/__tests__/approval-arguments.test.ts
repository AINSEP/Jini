import { describe, expect, it } from 'vitest';
import { approvalArgumentKind, approvalFieldLabel, approvalPathLabel, redactApprovalInput } from '../approval-arguments.js';

describe('redactApprovalInput', () => {
  it('replaces values under secret-like names by their length, at any depth', () => {
    const input = {
      smtpPassword: 'hunter2', to: 'ada@example.test', apiKeys: { apiKey: 'x' },
      servers: [{ host: 'mail', client_secret: 'abc' }],
    };
    const shown = redactApprovalInput({ value: input, locale: 'en' });
    expect(shown).toMatchObject({
      smtpPassword: 'Hidden value, 7 characters', to: 'ada@example.test',
      servers: [{ host: 'mail', client_secret: 'Hidden value, 3 characters' }],
    });
    expect(JSON.stringify(shown)).not.toMatch(/hunter2|"abc"/);
    // The copy is for display; the call still gets what was approved.
    expect(input.smtpPassword).toBe('hunter2');
  });

  it('counts characters, not UTF-16 units, and says one character in the singular', () => {
    expect(redactApprovalInput({ value: { password: '🔑' }, locale: 'en' })).toEqual({ password: 'Hidden value, 1 character' });
  });

  it('leaves values that reveal nothing readable', () => {
    const empty = { password: '', token: null, secret: true };
    expect(redactApprovalInput({ value: empty, locale: 'en' })).toEqual(empty);
  });
});

it.each([
  ['to', 'header'], ['message.recipients.0.name', 'header'], ['bccAddresses', 'header'], ['user.email', 'header'], ['pageTitle', 'header'],
  ['htmlBody', 'body'], ['payload.text', 'body'], ['emailCount', undefined], ['total', undefined],
])('reads the argument %s as %s', (path, kind) => {
  expect(approvalArgumentKind({ path })).toBe(kind);
});

describe('approval labels', () => {
  it.each([
    ['reply_to', 'Reply to'], ['replyTo', 'Reply to'], ['base-url', 'Base URL'], ['APIKey', 'API key'], ['sql', 'SQL'], ['title', 'Title'],
  ])('reads %s as %s', (name, label) => expect(approvalFieldLabel({ name })).toBe(label));

  it('counts list positions from 1 and keeps data keys verbatim', () => {
    expect(approvalPathLabel({ segments: ['toRecipients', 0, 'address'] })).toBe('To recipients › 1 › Address');
    expect(approvalPathLabel({ segments: ['files', 'notes/q_1.md', 'a.b@example.org', '2024'] }))
      .toBe('Files › notes/q_1.md › a.b@example.org › 2024');
  });
});
