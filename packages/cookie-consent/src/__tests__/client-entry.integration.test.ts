// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.jiniConsent;
  delete window.jiniConsentQueue;
  document.cookie = 'jini_choices=; Path=/; Max-Age=0';
  document.cookie = 'jini_region=; Path=/; Max-Age=0';
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-consent');
  document.documentElement.removeAttribute('data-consent-region');
  document.documentElement.removeAttribute('data-consent-gpc');
});

test('the browser entry installs consent from page config and applies a locally persisted choice', async () => {
  delete window.jiniConsent;
  delete window.jiniConsentQueue;
  document.cookie = 'jini_choices=; Path=/; Max-Age=0';
  document.cookie = 'jini_region=; Path=/; Max-Age=0';
  document.body.innerHTML = '<script id="jini-consent-config" type="application/json">{"contract":1,"policy":"entry-policy","regionMode":"opt-in","banner":"jini","evidence":{"mode":"local"}}</script>';
  const fetchUnexpected = vi.fn<typeof fetch>(async () => { throw new Error('This local page must not fetch'); });
  vi.stubGlobal('fetch', fetchUnexpected);
  vi.spyOn(Date, 'now').mockReturnValue(1000);

  // Import the shipped source entry itself; no explicit boot call can mask lost startup wiring.
  vi.resetModules();
  await import('../client.min.js');
  const api = window.jiniConsent!;
  expect(api.get()).toMatchObject({ policy: 'entry-policy', status: 'pending', analyticsLevel: 'none' });
  expect(document.documentElement.dataset.consent).toBe('pending');
  await api.set({ action: 'save' }, { choices: { functional: true, analytics: true, marketing: false } });
  expect(api.get()).toMatchObject({
    policy: 'entry-policy', status: 'set', at: 1000, receipt: 'local', analyticsLevel: 'full',
    allowed: { necessary: true, functional: true, analytics: true, marketing: false },
  });
  expect(document.documentElement.dataset.consent).toBe('set');
  const stored = document.cookie.split('; ').find(part => part.startsWith('jini_choices='))!;
  expect(JSON.parse(decodeURIComponent(stored.slice('jini_choices='.length)))).toEqual({
    v: 1, p: 'entry-policy', c: { functional: true, analytics: true, marketing: false }, t: 1000, a: 'save',
  });
  expect(fetchUnexpected).not.toHaveBeenCalled();
});
