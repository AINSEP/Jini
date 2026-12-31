import { describe, expect, it } from 'vitest';
import { scriptsDeliveredWhenConsentOff } from '../contracts/scripts.js';
import { KNOWN_TRACKERS, matchTracker, trackerHold } from '../contracts/trackers.js';
import { declaredScriptDelivery, renderScriptAssets } from '../render/scripts.js';
import { consentDeclarationReadiness } from '../site/readiness.js';

describe('known trackers', () => {
  it('lists between 20 and 30 hosts with an optional category', () => {
    const hosts = new Set(KNOWN_TRACKERS.map(tracker => tracker.host));
    expect(hosts.size).toBeGreaterThanOrEqual(20);
    expect(hosts.size).toBeLessThanOrEqual(30);
    for (const tracker of KNOWN_TRACKERS) expect(['functional', 'analytics', 'marketing']).toContain(tracker.category);
  });

  it.each([
    ['https://www.googletagmanager.com/gtm.js?id=x', 'googletagmanager.com'],
    ['//bat.bing.com/bat.js', 'bat.bing.com'],
    ['https://static.hotjar.com/c/hotjar-1.js', 'hotjar.com'],
    ['https://www.facebook.com/tr?id=1', 'facebook.com'],
    ['https://s.pinimg.com/ct/core.js', 's.pinimg.com'],
  ])('matches %s', (src, host) => {
    expect(matchTracker({ src })?.host).toBe(host);
  });

  it.each([
    '/theme/app.js', './bat.bing.com.js', 'https://s.pinimg.com/photo.jpg', 'https://c.bing.com/c.gif',
    'https://www.facebook.com/trips', 'https://nothotjar.com/x.js', 'https://site.example/?u=clarity.ms', 'data:text/plain,hotjar.com',
  ])('does not match %s', src => {
    expect(matchTracker({ src })).toBeUndefined();
  });

  it('supports a per-site replacement or extension', () => {
    for (const { vendor, purpose } of KNOWN_TRACKERS) expect(vendor && purpose).toBeTruthy();
    const extra = { ...KNOWN_TRACKERS[0]!, host: 'metrics.example' };
    const src = 'https://metrics.example/count';
    expect(matchTracker({ src }, { trackers: [...KNOWN_TRACKERS, extra] })).toBe(extra);
    expect(renderScriptAssets({ scripts: [{ src }] }, { trackers: [extra] })).toBe('');
    expect(matchTracker({ src: '//bat.bing.com/bat.js' }, { trackers: [extra] })).toBeUndefined();
  });

  it('holds by default and follows the owner choice', () => {
    const src = 'https://bat.bing.com/bat.js';
    expect(trackerHold({ src })?.category).toBe('marketing');
    expect(trackerHold({ src }, { choices: { 'bat.bing.com': { choice: 'keep' } } })).toBeNull();
    expect(trackerHold({ src }, { choices: { 'bat.bing.com': { choice: 'ask', category: 'analytics' } } })?.category).toBe('analytics');
    expect(trackerHold({ src }, { choices: { 'bat.bing.com': { choice: 'remove' } } })?.category).toBe('');
  });
});

describe('a declared known tracker', () => {
  const gtag = { src: 'https://www.googletagmanager.com/gtag/js?id=x' };
  const own = { src: '/theme/app.js' };
  const choose = (choice: 'keep' | 'remove') => ({ 'googletagmanager.com': { choice } });

  it('is never written without a choice and gains its category', () => {
    expect(renderScriptAssets({ scripts: [gtag, own] })).not.toContain('googletagmanager');
    expect(declaredScriptDelivery({ scripts: [gtag, own] }).scripts).toEqual([{ ...gtag, consent: ['analytics'] }]);
  });

  it('stays paused with the banner off until the owner chooses Keep', () => {
    const scripts = [gtag, own];
    expect(scriptsDeliveredWhenConsentOff({ scripts, config: { heldWhenConsentOff: false } })).toEqual([own]);
    expect(scriptsDeliveredWhenConsentOff({ scripts, config: { hostChoices: choose('keep') } })).toEqual(scripts);
    expect(renderScriptAssets({ scripts }, { choices: choose('keep') })).toContain('googletagmanager');
    expect(declaredScriptDelivery({ scripts }, { choices: choose('remove') })).toEqual({ head: expect.stringContaining('/theme/app.js'), scripts: [] });
  });

  it('loads without asking once kept, although a category was declared and the banner is on', () => {
    const ads = { src: '/ads.js', consent: ['marketing' as const] };
    const delivery = declaredScriptDelivery({ scripts: [{ ...gtag, consent: ['analytics'] }, ads] }, { choices: choose('keep') });
    expect(delivery.head).toContain('googletagmanager');
    expect(delivery.scripts).toEqual([ads]);
  });

  it('uses the owner category ahead of the declared purpose', () => {
    const choices = { 'googletagmanager.com': { choice: 'ask' as const, category: 'functional' as const } };
    const scripts = [{ ...gtag, consent: ['marketing' as const] }];
    expect(declaredScriptDelivery({ scripts }, { choices }).scripts).toEqual([{ ...gtag, consent: ['functional'] }]);
  });

  it('is reported with its own code and host so the host can show a card', () => {
    const report = consentDeclarationReadiness({ html: '', scripts: [gtag, { src: '/ads.js', consent: ['marketing'] }], runtimeSlot: true, bannerMode: 'off' });
    expect(report.warnings.map(({ code, host }) => [code, host])).toEqual([
      ['KNOWN_TRACKER_PAUSED', 'googletagmanager.com'], ['CONSENT_OFF_SCRIPT_HELD', undefined],
    ]);
  });
});

it('applies saved choices to optional external declarations outside the catalog', () => {
  const src = 'https://metrics.example/data.js';
  const scripts = [{ src, consent: ['analytics' as const] }];
  const choices = { 'metrics.example': { choice: 'remove' as const } };
  expect.soft(declaredScriptDelivery({ scripts }, { choices }).scripts).toEqual([]);
  expect(consentDeclarationReadiness({ html: '', scripts, runtimeSlot: true, bannerMode: 'off', hostChoices: choices }).warnings).toEqual([]);
  expect.soft(scriptsDeliveredWhenConsentOff({ scripts, config: { heldWhenConsentOff: false, hostChoices: choices } })).toEqual([]);
  expect(declaredScriptDelivery({ scripts }, { choices: { 'metrics.example': { choice: 'keep' } } }).head).toContain(src);
});
