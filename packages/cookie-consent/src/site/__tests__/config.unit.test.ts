/** withSiteConsentDefaultCss: the default banner style that fills an empty Custom CSS. */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { compileConsentCss } from '../../render/css.js';
import { SITE_CONSENT_DEFAULT_CSS, SITE_CONSENT_DEFAULTS, withSiteConsentDefaultCss } from '../config.js';

test('the default banner CSS passes the engine policy unchanged and sets no colors, so the theme colors stay', () => {
  const { css, problems } = compileConsentCss({ css: SITE_CONSENT_DEFAULT_CSS, tokens: {} });
  assert.deepEqual(problems, []);
  assert.ok(css.includes('#jini-consent{padding:16px;border-radius:14px}'));
  assert.ok(css.includes('#jini-consent button{border-radius:8px}'));
  assert.ok(css.includes('#jini-consent a{border-radius:6px}'));
  assert.doesNotMatch(SITE_CONSENT_DEFAULT_CSS, /(^|[^-])color\s*:/m);
});

test('an unset or blank Custom CSS gets the default style; the owner\'s own CSS is never replaced', () => {
  for (const customCss of [undefined, '', '  \n']) {
    assert.equal(withSiteConsentDefaultCss({ config: { title: 'T', customCss } }).customCss, SITE_CONSENT_DEFAULT_CSS, JSON.stringify(customCss));
  }
  const own = { title: 'T', customCss: '#jini-consent { padding: 12px; }' };
  assert.equal(withSiteConsentDefaultCss({ config: own }), own);
  const comment = { customCss: '/* plain engine look */' };
  assert.equal(withSiteConsentDefaultCss({ config: comment }), comment);
});

test('new sites default to a corner card, not a full-width bar', () => {
  assert.equal(SITE_CONSENT_DEFAULTS.placement, 'bottom-right');
});
