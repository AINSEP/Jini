import { describe, expect, it } from 'vitest';
import { redactJsonValue, redactText } from '../redaction.js';

describe('local redaction of request credentials', () => {
  it.each([
    'X-Auth-Token: made-up-token',
    'Authorization: Digest username="made-up-user", nonce="made-up-nonce", response="made-up-response"',
    'https://made-up-user:made-up-pw@example.test/path',
    'https://example.test/activate?userCode=made-up-code',
  ])('masks every credential in %s', (text) => {
    expect(redactText({ text })).not.toContain('made-up');
  });

  it('masks aliases of secret field names in parsed data', () => {
    const value = { passwd: 'made-up-1', passphrase: 'made-up-2', passcode: 'made-up-3', credentials: 'made-up-4' };
    expect(JSON.stringify(redactJsonValue({ value }))).not.toContain('made-up');
  });
});
