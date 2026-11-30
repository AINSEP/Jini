import { expect, it } from 'vitest';
import { CONFIG_ID, CONSENT_COOKIE } from '../contract.js';

it('keeps the public-page script and parsed-consent cookie identifiers stable', () => {
  expect(CONFIG_ID).toBe('jini-consent-config');
  expect(CONSENT_COOKIE).toBe('jini_choices');
});
