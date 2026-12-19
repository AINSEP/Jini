import assert from 'node:assert/strict';
import { test } from 'vitest';
import { consentDeclarationReadiness } from '../readiness.js';

const declaredScripts = [
  { src: '/ordinary.js' },
  { src: '/essential.js', consent: ['necessary'] },
  { src: 'https://user:password@example.test/stats.js?private=1#private', consent: ['analytics'] },
  { src: '/ads.js?private=2', consent: ['marketing'] },
];

test('off mode warns once per held declaration with its categories and redacted source', () => {
  const result = consentDeclarationReadiness({ html: '<p>Page</p>', scripts: declaredScripts, runtimeSlot: true, bannerMode: 'off' });
  const nextSteps = 'Turn the banner on, mark the script necessary only if it is essential, or set heldWhenConsentOff: false to deliver it without consent.';
  assert.deepEqual(result.warnings, [
    { code: 'CONSENT_OFF_SCRIPT_HELD', source: 'https://example.test/stats.js', message: `analytics script is held because the consent banner is off. ${nextSteps}` },
    { code: 'CONSENT_OFF_SCRIPT_HELD', source: '/ads.js', message: `marketing script is held because the consent banner is off. ${nextSteps}` },
  ]);
  assert.deepEqual(result.problems, []);
});

test('off mode with opt-in and both banner-on modes have no held script warnings', () => {
  const input = { html: '<p>Page</p>', scripts: declaredScripts, runtimeSlot: true };
  assert.deepEqual(consentDeclarationReadiness({ ...input, bannerMode: 'off', heldWhenConsentOff: false }).warnings, []);
  for (const bannerMode of ['jini', 'headless'] as const) {
    assert.deepEqual(consentDeclarationReadiness({ ...input, bannerMode }).warnings, []);
  }
});

test('the inventory cap preserves a warning for every listed held declaration', () => {
  const scripts = Array.from({ length: 101 }, (_, index) => ({ src: `/analytics-${index}.js`, consent: ['analytics'] }));
  const result = consentDeclarationReadiness({ html: '<p>Page</p>', scripts, runtimeSlot: true, bannerMode: 'off' });
  assert.equal(result.declarations.length + result.warnings.length, 200);
  assert.deepEqual(result.warnings.map(item => item.source), result.declarations.map(item => item.src));
  assert.deepEqual(result.problems.map(item => item.code), ['INVENTORY_TRUNCATED']);
  assert.equal(result.truncated, true);
});

test('diagnostics distinguish valid declarations and unmanaged executable content without changing bytes', () => {
  const html = '<html><head><script src="/stats.js"></script><script data-jini-declared-script src="https://example.test/always.js"></script></head><body><button onclick="privateCode()">Open</button></body></html>';
  const before = html;
  const result = consentDeclarationReadiness({ html, scripts: [{ src: '/stats.js', consent: ['analytics'] }, { src: 'https://example.test/always.js' }], runtimeSlot: false });
  assert.equal(html, before);
  assert.equal(result.declarations.length, 2);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.warnings.map(item => item.code).sort(), ['MISSING_RUNTIME_SLOT', 'UNMANAGED_CONTENT', 'UNMANAGED_CONTENT']);
  assert.ok(result.warnings.some(item => item.source === '/stats.js'), 'a raw duplicate of a declaration still runs unmanaged');
  assert.ok(!JSON.stringify(result).includes('privateCode'));
});

test('refused active plugin declarations remain readiness blockers', () => {
  const result = consentDeclarationReadiness({ html: '<p>Page</p>', scripts: [], runtimeSlot: true,
    problems: ['Active plugin declaration has an unknown consent category.'] });
  assert.deepEqual(result.declarations, []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.problems, [{ code: 'INVALID_SCRIPT_DECLARATION', message: 'Active plugin declaration has an unknown consent category.' }]);
});

test('diagnostic source redaction does not mutate the authored declaration', () => {
  const script = Object.freeze({ src: 'https://user:password@example.test/a.js?private=1#private', consent: Object.freeze(['analytics']) });
  const scripts = Object.freeze([script]);
  const result = consentDeclarationReadiness({ html: '<p>Page</p>', scripts, runtimeSlot: true });
  assert.equal(result.declarations[0]!.src, 'https://example.test/a.js');
  assert.equal(script.src, 'https://user:password@example.test/a.js?private=1#private');
  assert.deepEqual(result.problems, []);
});

test('live iframe, object and embed sources are unmanaged; inert frames and templates remain inert', () => {
  const html = '<iframe src="https://user:password@example.test/frame?private=1#private"></iframe><object data="/document.pdf?private=1"></object><embed src="/embedded.bin?private=1"><iframe data-src="https://example.test/inert"></iframe><template><iframe src="https://example.test/later"></iframe></template>';
  const result = consentDeclarationReadiness({ html, scripts: [], runtimeSlot: true });
  assert.deepEqual(result.warnings.map(item => item.tag).sort(), ['embed', 'iframe', 'object']);
  assert.deepEqual(result.warnings.map(item => item.source).sort(), ['/document.pdf', '/embedded.bin', 'https://example.test/frame']);
  assert.ok(result.warnings.every(item => item.code === 'UNMANAGED_CONTENT' && !('category' in item)));
  assert.ok(!JSON.stringify(result).includes('private'));
});
