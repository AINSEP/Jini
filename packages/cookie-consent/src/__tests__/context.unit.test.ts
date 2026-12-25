// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { bootWithContext, type ClientPorts } from '../client/index.js';
import { bootWithContext as bootCoreWithContext } from '../client/runtime.js';

const config = { contract: 1, policy: 'snapshot', regionMode: 'opt-in', banner: 'headless', context: '/_consent/context', scripts: [{ src: '/stats.js', consent: ['analytics'] }] };
const ports = () => ({ doc: document, fetch: vi.fn(), now: Date.now, gpc: () => false, reload: vi.fn(), importModule: vi.fn() }) as ClientPorts & { fetch: ReturnType<typeof vi.fn> };
beforeEach(() => { sessionStorage.clear(); delete window.jiniConsent; delete window.jiniConsentQueue; document.body.innerHTML = `<script id="jini-consent-config" type="application/json">${JSON.stringify(config)}</script>`; });
afterEach(() => { vi.restoreAllMocks(); });

test('disabled or missing config makes no request and never reads consent storage', async () => {
  const cookie = vi.spyOn(document, 'cookie', 'get');
  for (const body of ['', JSON.stringify({ ...config, banner: 'off' })]) {
    document.getElementById('jini-consent-config')!.textContent = body;
    const supplied = ports();
    expect(await bootWithContext({ win: window }, { ports: supplied })).toBeUndefined();
    expect(supplied.fetch).not.toHaveBeenCalled();
    expect(supplied.importModule).not.toHaveBeenCalled();
  }
  expect(cookie).not.toHaveBeenCalled();
});

test('a disabled context makes one no-store request and no storage reads or optional startup', async () => {
  const cookie = vi.spyOn(document, 'cookie', 'get');
  const supplied = ports();
  supplied.fetch.mockResolvedValue({ ok: true, json: async () => ({ enabled: false }) });
  expect(await bootWithContext({ win: window }, { ports: supplied })).toBeUndefined();
  expect(supplied.fetch).toHaveBeenCalledOnce();
  expect(supplied.fetch).toHaveBeenCalledWith('/_consent/context', { credentials: 'same-origin', cache: 'no-store' });
  expect(cookie).not.toHaveBeenCalled();
  expect(supplied.importModule).not.toHaveBeenCalled();
  expect(document.querySelector('script[src]')).toBeNull();
});

test('context failure never starts optional code or reads a cached choice', async () => {
  const cookie = vi.spyOn(document, 'cookie', 'get');
  const supplied = ports();
  supplied.fetch.mockRejectedValue(new Error('offline'));
  expect(await bootWithContext({ win: window }, { ports: supplied })).toBeUndefined();
  expect(cookie).not.toHaveBeenCalled();
  expect(document.querySelector('script[src]')).toBeNull();
});

test('stale banner copy cannot collect consent: reload first, then boot the matching published page', async () => {
  const cookie = vi.spyOn(document, 'cookie', 'get');
  const supplied = ports();
  const bridge = vi.fn();
  window.jiniConsentQueue = [{ id: 'queued-bridge', kind: 'consent-bridge', mount: bridge }] as never;
  document.getElementById('jini-consent-config')!.textContent = JSON.stringify({ ...config, scripts: [{ src: '/menu.js' }, ...config.scripts] });
  supplied.fetch.mockResolvedValue({ ok: true, json: async () => ({ enabled: true, policy: 'published', regionMode: 'auto' }) });
  expect(await bootWithContext({ win: window }, { ports: supplied })).toBeUndefined();
  expect(supplied.reload).toHaveBeenCalledOnce();
  expect(cookie).not.toHaveBeenCalled();
  expect(window.jiniConsent).toBeUndefined();
  expect(supplied.importModule).not.toHaveBeenCalled();
  expect(bridge).not.toHaveBeenCalled();
  expect(document.querySelector('script[src]')).toBeNull();

  // Model the revalidated document: copy and config now name the same publication as context.
  document.getElementById('jini-consent-config')!.textContent = JSON.stringify({ ...config, policy: 'published' });
  const api = await bootWithContext({ win: window }, { ports: supplied });
  expect(supplied.reload).toHaveBeenCalledOnce();
  expect(bridge).toHaveBeenCalledOnce();
  expect(api!.get().policy).toBe('published');
  expect(api!.get().allowed.analytics).toBe(false);
  expect(document.querySelector('script[src]')).toBeNull();
});


test('a cached page reloads once for its policy across repeated document boots', async () => {
  const supplied = ports();
  supplied.fetch.mockResolvedValue({ ok: true, json: async () => ({ enabled: true, policy: 'published', regionMode: 'auto' }) });
  expect(await bootWithContext({ win: window }, { ports: supplied })).toBeUndefined();
  // A shared cache can return the identical stale page after the first reload.
  document.body.innerHTML = `<script id="jini-consent-config" type="application/json">${JSON.stringify(config)}</script>`;
  expect(await bootWithContext({ win: window }, { ports: supplied })).toBeUndefined();
  expect(supplied.reload).toHaveBeenCalledOnce();
  expect(window.jiniConsent).toBeUndefined();
  document.getElementById('jini-consent-config')!.textContent = JSON.stringify({ ...config, policy: 'another-snapshot' });
  await bootWithContext({ win: window }, { ports: supplied });
  expect(supplied.reload).toHaveBeenCalledTimes(2);
});

test('an HTTP refusal ignores even a valid-looking context and leaves the consent runtime inactive', async () => {
  const cookie = vi.spyOn(document, 'cookie', 'get');
  const supplied = ports();
  supplied.fetch.mockResolvedValue(Response.json({ enabled: true, policy: 'snapshot', regionMode: 'auto' }, { status: 503 }));
  expect(await bootWithContext({ win: window }, { ports: supplied })).toBeUndefined();
  expect(supplied.fetch.mock.calls).toEqual([['/_consent/context', { credentials: 'same-origin', cache: 'no-store' }]]);
  expect(window.jiniConsent).toBeUndefined();
  expect(cookie).not.toHaveBeenCalled();
  expect(supplied.reload).not.toHaveBeenCalled();
});

test('core context boot returns an installed API without reading config, cookies or context again', async () => {
  const supplied = ports();
  supplied.fetch.mockResolvedValue(Response.json({ enabled: true, policy: 'snapshot', regionMode: 'opt-in' }));
  const api = (await bootCoreWithContext({ win: window }, { ports: supplied }))!;
  expect(api.get().policy).toBe('snapshot');
  expect(window.jiniConsent).toBe(api);

  document.body.innerHTML = '';
  const cookie = vi.spyOn(document, 'cookie', 'get');
  const second = ports();
  expect(await bootCoreWithContext({ win: window }, { ports: second })).toBe(api);
  expect(cookie).not.toHaveBeenCalled();
  expect(second.fetch).not.toHaveBeenCalled();
  expect(second.importModule).not.toHaveBeenCalled();
  expect(supplied.fetch.mock.calls).toEqual([['/_consent/context', { credentials: 'same-origin', cache: 'no-store' }]]);
});

test('core boot without a context URL installs the page and passes its API to the banner binding', async () => {
  document.getElementById('jini-consent-config')!.textContent = JSON.stringify({ ...config, context: undefined, banner: 'jini' });
  document.documentElement.removeAttribute('data-consent');
  const supplied = ports();
  const bindBanner = vi.fn();
  const api = (await bootCoreWithContext({ win: window }, { ports: supplied, bindBanner }))!;
  expect(window.jiniConsent).toBe(api);
  expect(api.get()).toMatchObject({ policy: 'snapshot', region: 'opt-in', status: 'pending', analyticsLevel: 'none' });
  expect(document.documentElement.dataset.consent).toBe('pending');
  expect(bindBanner.mock.calls).toEqual([[{ api, doc: document }]]);
  expect(supplied.fetch).not.toHaveBeenCalled();
  expect(supplied.importModule).not.toHaveBeenCalled();
});

test('core context boot uses window fetch when ports are omitted and accepts an unbound Jini banner', async () => {
  document.getElementById('jini-consent-config')!.textContent = JSON.stringify({ ...config, banner: 'jini' });
  document.documentElement.removeAttribute('data-consent');
  const fetchContext = vi.fn<typeof fetch>(async () => Response.json({ enabled: true, policy: 'snapshot', regionMode: 'opt-in' }));
  vi.stubGlobal('fetch', fetchContext);
  vi.spyOn(Date, 'now').mockReturnValue(1000);
  try {
    const api = (await bootCoreWithContext({ win: window }))!;
    expect(window.jiniConsent).toBe(api);
    expect(api.get()).toMatchObject({ policy: 'snapshot', region: 'opt-in', status: 'pending', analyticsLevel: 'none' });
    expect(fetchContext.mock.calls).toEqual([['/_consent/context', { credentials: 'same-origin', cache: 'no-store' }]]);
    expect(fetchContext.mock.contexts).toEqual([window]);
    expect(document.documentElement.dataset.consent).toBe('pending');
  } finally { vi.unstubAllGlobals(); }
});

test.each(['getItem', 'setItem'] as const)('blocked sessionStorage.%s withholds a stale page and permits a guarded reload after recovery', async operation => {
  const supplied = ports();
  // Each fetch returns a fresh body, including the retry after storage recovers.
  supplied.fetch.mockImplementation(async () => Response.json({ enabled: true, policy: 'published', regionMode: 'auto' }));
  const cookie = vi.spyOn(document, 'cookie', 'get');
  const blocked = vi.spyOn(Storage.prototype, operation).mockImplementation(() => { throw new DOMException('Storage blocked', 'SecurityError'); });

  expect(await bootCoreWithContext({ win: window }, { ports: supplied })).toBeUndefined();
  expect(blocked).toHaveBeenCalledWith('jini-consent-reload:snapshot', ...(operation === 'setItem' ? ['1'] : []));
  expect(window.jiniConsent).toBeUndefined();
  expect(supplied.reload).not.toHaveBeenCalled();
  expect(cookie).not.toHaveBeenCalled();
  expect(supplied.importModule).not.toHaveBeenCalled();

  blocked.mockRestore();
  expect(await bootCoreWithContext({ win: window }, { ports: supplied })).toBeUndefined();
  expect(sessionStorage.getItem('jini-consent-reload:snapshot')).toBe('1');
  expect(supplied.reload).toHaveBeenCalledTimes(1);
  expect(supplied.reload).toHaveBeenCalledWith();
  expect(supplied.fetch.mock.calls).toEqual([
    ['/_consent/context', { credentials: 'same-origin', cache: 'no-store' }],
    ['/_consent/context', { credentials: 'same-origin', cache: 'no-store' }],
  ]);
  expect(window.jiniConsent).toBeUndefined();
  expect(cookie).not.toHaveBeenCalled();
});

test('a late context failure returns the runtime installed by a concurrent boot', async () => {
  const supplied = ports();
  let fail!: () => void;
  supplied.fetch.mockReturnValueOnce(new Promise<Response>((_, reject) => {
    fail = () => reject(new Error('offline'));
  })).mockResolvedValueOnce({ ok: true, json: async () => ({ enabled: true, policy: config.policy, regionMode: 'auto' }) });
  const pending = bootWithContext({ win: window }, { ports: supplied });
  const installed = await bootWithContext({ win: window }, { ports: supplied });
  fail();
  expect(installed).toBeDefined();
  expect(await pending).toBe(installed);
});
