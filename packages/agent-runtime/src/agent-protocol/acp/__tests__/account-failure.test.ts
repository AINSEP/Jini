import { describe, expect, it } from 'vitest';
import { accountFailureDetails } from '../account-failure.js';

describe('accountFailureDetails', () => {
  it('includes actionUrl when present', () => {
    expect(
      accountFailureDetails({ failure: { code: 'X', message: 'm', action: 'recharge', actionUrl: 'https://example.com' } }),
    ).toEqual({ kind: 'account_failure', action: 'recharge', actionUrl: 'https://example.com' });
  });

  it('omits actionUrl when absent', () => {
    expect(accountFailureDetails({ failure: { code: 'X', message: 'm', action: 'relogin' } })).toEqual({
      kind: 'account_failure',
      action: 'relogin',
    });
  });
});
