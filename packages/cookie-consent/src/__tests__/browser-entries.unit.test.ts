// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { renderBanner } from '../render/index.js';

let cleanupListeners: () => void;
beforeEach(() => {
  vi.resetModules();
  delete window.jiniConsent;
  delete window.jiniConsentQueue;
  sessionStorage.clear();
  document.cookie = 'jini_choices=; Path=/; Max-Age=0';
  document.cookie = 'jini_region=; Path=/; Max-Age=0';
  document.documentElement.removeAttribute('data-consent');
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('unexpected network request'))));
  const listeners = vi.spyOn(document, 'addEventListener');
  const windowListeners = vi.spyOn(window, 'addEventListener');
  cleanupListeners = () => {
    for (const [name, listener, options] of listeners.mock.calls) document.removeEventListener(name, listener, options);
    for (const [name, listener, options] of windowListeners.mock.calls) window.removeEventListener(name, listener, options);
  };
});
afterEach(() => {
  cleanupListeners();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.jiniConsent;
  delete window.jiniConsentQueue;
});

function mountPage(_required: Record<string, never>): void {
  const rendered = renderBanner({ mode: 'jini', client: { contract: 1, policy: 'source-entry', regionMode: 'opt-in' }, copy: {} }, { evidence: { mode: 'local' } });
  document.head.innerHTML = rendered.head;
  document.body.innerHTML = rendered.body;
}

test('the core source entry boots the published page and replaces its contribution queue without granting', async () => {
  mountPage({});
  window.jiniConsentQueue = [];
  const ready = vi.fn();
  document.addEventListener('jini:consent-ready', ready);
  await import('../client.min.js');
  expect(window.jiniConsent!.get()).toMatchObject({ policy: 'source-entry', status: 'pending', allowed: { analytics: false, marketing: false, functional: false } });
  expect(Array.isArray(window.jiniConsentQueue)).toBe(false);
  expect(ready).toHaveBeenCalledTimes(1);
  expect((ready.mock.calls[0]![0] as CustomEvent).detail).toBe(window.jiniConsent);
  expect(fetch).not.toHaveBeenCalled();
});

test('extensions loaded before the core bind the ready banner once and wire its reject action', async () => {
  mountPage({});
  await import('../extensions.min.js');
  expect(window.jiniConsent).toBeUndefined();
  await import('../client.min.js');
  const api = window.jiniConsent!;
  expect(api.plugins.list({ kind: 'consent-bridge' }).map(plugin => plugin.id)).toContain('jini-banner');
  document.dispatchEvent(new CustomEvent('jini:consent-ready', { detail: api }));
  expect(api.plugins.list({ kind: 'consent-bridge' }).filter(plugin => plugin.id === 'jini-banner')).toHaveLength(1);
  const set = vi.spyOn(api, 'set');
  (document.querySelector('#jini-consent [data-consent-action="reject"]') as HTMLButtonElement).click();
  expect(set).toHaveBeenCalledTimes(1);
  await expect(set.mock.results[0]!.value).resolves.toMatchObject({ status: 'set', action: 'reject' });
  expect(api.get()).toMatchObject({ status: 'set', action: 'reject', allowed: { analytics: false, marketing: false, functional: false } });
  expect((document.getElementById('jini-consent') as HTMLElement).hidden).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});

test('extensions loaded after the core install immediately and a ready notification cannot double-bind', async () => {
  mountPage({});
  await import('../client.min.js');
  await import('../extensions.min.js');
  const api = window.jiniConsent!;
  document.dispatchEvent(new CustomEvent('jini:consent-ready', { detail: api }));
  expect(api.plugins.list({ kind: 'consent-bridge' }).map(plugin => plugin.id)).toEqual(['jini-banner']);
  expect((document.getElementById('jini-consent') as HTMLElement).hidden).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

test('malformed optional-feature configuration leaves an already-booted core without installed bridges', async () => {
  mountPage({});
  await import('../client.min.js');
  document.getElementById('jini-consent-config')!.textContent = '{broken';
  await import('../extensions.min.js');
  document.dispatchEvent(new CustomEvent('jini:consent-ready'));
  expect(window.jiniConsent!.get().status).toBe('pending');
  expect(window.jiniConsent!.plugins.list({ kind: 'consent-bridge' })).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

test('missing optional-feature configuration leaves the core usable until a valid ready notification', async () => {
  mountPage({});
  await import('../client.min.js');
  const config = document.getElementById('jini-consent-config')!;
  config.remove();
  await import('../extensions.min.js');
  const api = window.jiniConsent!;
  expect(api.plugins.list({ kind: 'consent-bridge' })).toEqual([]);
  expect(api.get().status).toBe('pending');
  document.head.append(config);
  document.dispatchEvent(new CustomEvent('jini:consent-ready', { detail: api }));
  expect(api.plugins.list({ kind: 'consent-bridge' }).map(plugin => plugin.id)).toEqual(['jini-banner']);
  expect(fetch).not.toHaveBeenCalled();
});

test('withdrawing a declared script removes it and requests one reload through the extensions entry', async () => {
  mountPage({});
  const config = document.getElementById('jini-consent-config')!;
  config.textContent = JSON.stringify({ contract: 1, policy: 'source-entry', regionMode: 'opt-in', banner: 'jini',
    evidence: { mode: 'local' }, scripts: [{ src: '/stats.js', consent: ['analytics'] }] });
  const reload = vi.fn();
  vi.stubGlobal('location', { reload });
  await import('../client.min.js');
  await import('../extensions.min.js');
  const api = window.jiniConsent!;
  await api.set({ action: 'accept' });
  expect(document.querySelector('script[src="/stats.js"]')?.getAttribute('src')).toBe('/stats.js');
  expect(reload).not.toHaveBeenCalled();
  await api.set({ action: 'reject' });
  expect(api.get()).toMatchObject({ status: 'set', action: 'reject', allowed: { analytics: false, marketing: false, functional: false } });
  expect(document.querySelector('script[src="/stats.js"]')).toBeNull();
  expect(reload).toHaveBeenCalledExactlyOnceWith();
  await api.set({ action: 'reject' });
  expect(reload).toHaveBeenCalledTimes(1);
});
