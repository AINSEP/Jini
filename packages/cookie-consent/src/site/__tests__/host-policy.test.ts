import { expect, it } from 'vitest';
import { SITE_CONSENT_DEFAULTS } from '../config.js';
import { parseTrackerHostPolicy, resolveTrackerHost, withTrackerHostDecision } from '../host-policy.js';
import { prepareConsentHtml } from '../managed-html.js';
import { consentDeclarationReadiness } from '../readiness.js';
import { parseConsentConfig } from '../validation.js';

it('normalizes revision keys, preserves old payloads, and refuses unknown policy versions', () => {
  expect(parseConsentConfig({ value: SITE_CONSENT_DEFAULTS })).toEqual(SITE_CONSENT_DEFAULTS);
  const raw = { ...SITE_CONSENT_DEFAULTS, trackerPolicy: {
    version: 1, hosts: { 'BAT.BING.COM.': { category: 'marketing', decision: 'keep' } },
  } };
  expect(parseConsentConfig({ value: JSON.parse(JSON.stringify(raw)) })).toEqual({
    ...SITE_CONSENT_DEFAULTS,
    trackerPolicy: { version: 1, hosts: { 'bat.bing.com': { category: 'marketing', decision: 'keep' } } },
  });
  expect(() => parseConsentConfig({ value: { ...raw, trackerPolicy: { ...raw.trackerPolicy, version: 2 } } }))
    .toThrow('Unsupported tracker policy version. Expected version 1.');
  expect(() => parseTrackerHostPolicy({ value: { version: 1, hosts: {
    'bat.bing.com': raw.trackerPolicy.hosts['BAT.BING.COM.'], 'BAT.BING.COM.': raw.trackerPolicy.hosts['BAT.BING.COM.'],
  } } })).toThrow('Tracker host "bat.bing.com" is listed more than once.');
});

it('makes a repeated choice a no-op and prefers an exact host decision', () => {
  const choice = { category: 'analytics', decision: 'keep' } as const;
  const policy = withTrackerHostDecision({ host: 'Google-Analytics.COM.', choice });
  expect(withTrackerHostDecision({ policy, host: 'google-analytics.com', choice })).toBe(policy);
  const next = withTrackerHostDecision({ policy, host: 'www.google-analytics.com', choice: { category: 'analytics', decision: 'remove' } });
  expect(resolveTrackerHost({ trackerPolicy: next, host: 'www.google-analytics.com' })).toEqual({
    host: 'www.google-analytics.com', vendor: 'Google Analytics', category: 'analytics', decision: 'remove',
  });
  expect(resolveTrackerHost({ trackerPolicy: next, host: 'ssl.google-analytics.com' })).toEqual({
    host: 'ssl.google-analytics.com', vendor: 'Google Analytics', ...choice,
  });
});

it('applies Keep, Ask and Remove to whole elements and merges choices into declaration evidence', () => {
  const keep = '<script src="https://bat.bing.com/bat.js"></script>';
  const ask = '<script data-custom src="https://metrics.example.test/p.js"></script>';
  const remove = '<script>/* https://www.clarity.ms/tag */</script>';
  const html = keep + ask + remove;
  const trackerPolicy = parseTrackerHostPolicy({ value: { version: 1, hosts: {
    'bat.bing.com': { decision: 'keep', category: 'marketing' },
    'metrics.example.test': { decision: 'ask', category: 'functional' },
    'clarity.ms': { decision: 'remove', category: 'analytics' },
  } } });
  const findings = [
    { host: 'bat.bing.com', vendor: 'Microsoft Advertising', decision: 'keep', category: 'marketing' },
    { host: 'metrics.example.test', vendor: null, decision: 'ask', category: 'functional' },
    { host: 'www.clarity.ms', vendor: 'Microsoft Clarity', decision: 'remove', category: 'analytics' },
  ];
  expect(prepareConsentHtml({ html, trackerPolicy })).toEqual({
    html: keep + '<template data-jini-held-script="functional">' + ask + '</template>',
    trackers: findings,
    hasHeldItems: true,
  });
  const inventory = consentDeclarationReadiness({ html, trackerPolicy, runtimeSlot: true,
    scripts: [{ src: 'https://metrics.example.test/p.js?secret=value' }] });
  expect(inventory.trackers).toEqual(findings);
  expect(inventory.declarations).toEqual([{ src: 'https://metrics.example.test/p.js' }]);
  expect(inventory.problems).toEqual([]);
  expect(prepareConsentHtml({ html: keep + remove, trackerPolicy }).hasHeldItems).toBe(false);
});

it('never applies or downgrades a future Keep decision during a v1 edit', () => {
  const policy = JSON.parse('{"version":2,"hosts":{"bat.bing.com":{"category":"marketing","decision":"keep"}}}');
  const host = 'bat.bing.com';
  expect(resolveTrackerHost({ host, trackerPolicy: policy })).toEqual({
    host, vendor: 'Microsoft Advertising', category: 'marketing', decision: 'ask',
  });
  expect(() => withTrackerHostDecision({ policy, host, choice: { category: 'marketing', decision: 'keep' } }))
    .toThrow('Unsupported tracker policy version. Expected version 1.');
  expect(policy.version).toBe(2);
});
