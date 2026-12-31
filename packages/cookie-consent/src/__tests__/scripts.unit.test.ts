// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { holdTrackerTags } from '../site/hold-trackers.js';
import { renderBanner } from '../render/banner.js';
import { validateScripts } from '../policy.js';
import { allows } from '../contracts/scripts.js';
import { createCookieConsent } from '../client/index.js';

test('declarations use all effective permissions and reject unknown purposes', () => {
  const state = { allowed: { necessary: true, functional: true, analytics: false, marketing: true } };
  expect(allows({ state })).toBe(true);
  expect(allows({ state, consent: ['functional', 'marketing'] })).toBe(true);
  expect(allows({ state, consent: ['analytics', 'marketing'] })).toBe(false);
  expect(allows({ state, consent: ['unknown'] as never })).toBe(false);
  expect(validateScripts({ scripts: [{ src: '/menu.js' }, { src: 'https://example.com/pixel.js' }] }).problems).toEqual([]);
  expect(validateScripts({ scripts: [{ src: '/bad.js', consent: ['unknown'] }, { src: 'javascript:bad()' }] }).scripts).toEqual([]);
});

test('declared scripts start in order once; withdrawal while loading cancels the queue and reloads', async () => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  document.cookie = 'jini_choices=; Max-Age=0; Path=/';
  const reload = vi.fn();
  const api = createCookieConsent({ config: { contract: 1, policy: 'scripts', regionMode: 'opt-in', banner: 'headless', scripts: [
    { src: '/menu.js' }, { src: '/stats.js', consent: ['analytics'] }, { src: '/pixel.js', consent: ['analytics', 'marketing'] },
  ] }, ports: { doc: document, fetch: vi.fn(), now: Date.now, gpc: () => false, reload, importModule: vi.fn() } });
  const sources = () => [...document.querySelectorAll('script[src]')].map(s => s.getAttribute('src'));
  expect(sources()).toEqual(['/menu.js']);
  document.querySelector('script')!.dispatchEvent(new Event('load'));
  await api.set({ action: 'save' }, { choices: { analytics: true } });
  await Promise.resolve();
  expect(api.allows({ consent: ['analytics', 'marketing'] })).toBe(false);
  expect(sources()).toEqual(['/menu.js', '/stats.js']);
  await api.set({ action: 'reject' });
  expect(reload).toHaveBeenCalled();
  await api.set({ action: 'accept' });
  expect(sources().filter(s => s === '/stats.js')).toHaveLength(0);
});

test('malformed absolute URLs are refused while HTTP(S) and existing relative paths stay valid', () => {
  const invalid = ['https://', 'http://', 'https://[broken', 'https://example.com:bad/stats.js'];
  const rejected = validateScripts({ scripts: invalid.map(src => ({ src })) });
  expect(rejected.scripts).toEqual([]);
  expect(rejected.problems).toHaveLength(invalid.length);
  const valid = ['https://example.com/stats.js', 'http://localhost/menu.js', '/menu.js', './scripts/menu.js', '../scripts/menu.js'];
  const accepted = validateScripts({ scripts: valid.map(src => ({ src })) });
  expect(accepted.problems).toEqual([]);
  expect(accepted.scripts.map(script => script.src)).toEqual(valid);
});

test('keeps exact declarations and reports each malformed neighbour at its original position', () => {
  const accepted = { src: '/valid.js', consent: ['necessary', 'analytics'] };
  expect(validateScripts({ scripts: undefined })).toEqual({ scripts: [], problems: [] });
  expect(validateScripts({ scripts: { src: '/single.js' } })).toEqual({ scripts: [], problems: ['scripts must be an array'] });
  const scripts = [null, { src: ' ' }, accepted, { src: '/invalid.js', consent: 'analytics' }, { src: '/spaced path.js' }, { src: '/plain.js', consent: [] }];
  expect(validateScripts({ scripts })).toEqual({ scripts: [accepted, { src: '/plain.js', consent: [] }], problems: [0, 1, 3, 4]
    .map((index) => `scripts[${index}] needs an HTTP(S) or relative src and known consent categories`) });
});

test('a regional default alone never releases known trackers', () => {
  const src = 'https://bat.bing.com/bat.js';
  const client = { contract: 1 as const, policy: 'regional', regionMode: 'opt-out' as const, scripts: [{ src }] };
  document.head.innerHTML = renderBanner({ mode: 'headless', client, copy: {} }).head;
  document.body.innerHTML = holdTrackerTags({ html: '<script src="//static.hotjar.com/c/example.js"></script>' }).html;
  const config = JSON.parse(document.querySelector('#jini-consent-config')!.textContent!);
  const api = createCookieConsent({ config, ports: { doc: document, fetch: vi.fn(), now: Date.now, gpc: () => false, reload: vi.fn(), importModule: vi.fn() } });
  expect(api.get().status).toBe('pending');
  expect([...document.querySelectorAll('script[src]')]).toEqual([]);
});
