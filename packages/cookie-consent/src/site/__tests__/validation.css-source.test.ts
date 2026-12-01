/** @file consentConfigProblems hands the saved Custom CSS and appearance tokens to the engine compiler. */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { SITE_CONSENT_DEFAULTS } from '../config.js';
import { consentConfigProblems, parseConsentConfig } from '../validation.js';

const base = { ...SITE_CONSENT_DEFAULTS, enabled: true };

test('a refused Custom CSS rule is reported on the appearance field', () => {
  const config = parseConsentConfig({ value: { ...base, customCss: '#jini-consent { position: fixed; }' } });
  const problems = consentConfigProblems({ config, trustedRegion: false }).filter(problem => problem.field === 'appearance');
  assert.ok(problems.length > 0, JSON.stringify(problems));
});

test('unreadable appearance tokens are reported on the appearance field', () => {
  const config = parseConsentConfig({ value: { ...base, appearance: { backgroundColor: '#fff', textColor: '#fff' } } });
  const problems = consentConfigProblems({ config, trustedRegion: false }).filter(problem => problem.field === 'appearance');
  assert.ok(problems.some(problem => problem.code === 'contrast'), JSON.stringify(problems));
});

test('cssBlocks false leaves CSS problems to the preview', () => {
  const config = parseConsentConfig({ value: { ...base, customCss: '#jini-consent { position: fixed; }' } });
  assert.deepEqual(consentConfigProblems({ config, trustedRegion: false }, { cssBlocks: false }).filter(problem => problem.field === 'appearance'), []);
});

test.each([false, true])('requires a safe privacy link only when consent is enabled (%s)', enabled => {
  const config = parseConsentConfig({ value: { ...base, enabled, privacyPolicyUrl: 'http://example.test/privacy' } });
  assert.deepEqual(consentConfigProblems({ config, trustedRegion: false }), enabled ? [{
    code: 'PRIVACY_LINK_REQUIRED', field: 'privacyPolicyUrl',
    message: 'Link a published privacy page or a credential-free HTTPS privacy policy.',
  }] : []);
});

test.each([false, true])('refuses global opt-out even when the region header is trusted (%s)', trustedRegion => {
  const config = parseConsentConfig({ value: { ...base, regionMode: 'opt-out' } });
  assert.deepEqual(consentConfigProblems({ config, trustedRegion }), [{
    code: 'GLOBAL_OPT_OUT_REFUSED', field: 'regionMode',
    message: 'Use automatic region mode for US opt-out. EU, UK and unknown regions must keep Reject.',
  }]);
});
