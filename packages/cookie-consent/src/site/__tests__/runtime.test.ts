import { expect, it, vi } from 'vitest';
import type { SiteConsentRegistrationPorts } from '../runtime.js';
import type { ConsentRequestFacts } from '../runtime.js';
import type { Reply } from './runtime-fixture.js';
import { CONSENT_COOKIE } from '../../contract.js';
import { app, fixture, policy, reply, request, registration, type Deps } from './runtime-fixture.js';

// Moved from Tovu's site-cookie-consent.regressions.unit.test.ts: this invariant belongs
// to the consent lifecycle and needs no Express or filesystem adapter.
it('two app mounts share one pending refresh and off-mode assets never read visitor cookies', async () => {
  const f = fixture({}); let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  f.deps.policy = async () => { await held; return { ...policy, enabled: false }; };
  for (const target of [app({}), app({})]) f.runtime.applySiteCookieConsent({ registration: registration({ app: target }), deps: f.deps, consent: f.deps.cookieConsent });
  await Promise.resolve(); await Promise.resolve();
  expect(f.readPolicy).toHaveBeenCalledOnce();
  release(); await f.deps.cookieConsent.refresh?.();
  const header = vi.fn(({ name }: { name: string }) => { if (name === 'cookie') throw new Error('Off mode read a cookie'); return undefined; });
  const req = request({ header });
  expect((await f.runtime.readSiteVisitorConsent({ deps: f.deps, req })).analyticsLevel).toBe('anonymous');
  expect(await f.runtime.readSiteAnalyticsProof({ deps: f.deps, req })).toBeUndefined();
  const assets = await f.runtime.siteConsentDocumentAssets({ deps: f.deps, request: req, scripts: [{ src: '/ordinary.js' }] });
  expect(assets.head).toContain('/ordinary.js'); expect(assets.body).toBe('');
  const preview = await f.runtime.siteConsentDocumentAssets({ deps: f.deps, request: request({ header, preview: true }), scripts: [{ src: '/ordinary.js' }] });
  expect(preview.head).toContain('/ordinary.js'); expect(preview.body).toBe('');
  expect(header.mock.calls.some(([input]) => input.name === 'cookie')).toBe(false);
  expect(f.createLimiter).toHaveBeenCalledTimes(4); expect(f.openReceiptStore).toHaveBeenCalledTimes(2);
});

it('leaves embeds and optional declarations inert during boot without a policy', async () => {
  const f = fixture({});
  f.deps.policy = async () => { throw new Error('Policy is still loading'); };
  f.runtime.applySiteCookieConsent({ registration: registration({ app: app({}) }), deps: f.deps, consent: f.deps.cookieConsent });
  expect(f.deps.cookieConsent.embedConsentOff?.()).toBe(false);
  const input = { deps: f.deps, request: request({}), scripts: [{ src: '/optional.js', consent: ['analytics'] as const }] };
  expect(await f.runtime.siteConsentDocumentAssets(input)).toEqual({ head: '', body: '' });
  expect(await f.runtime.siteConsentDocumentAssets({ ...input, static: true })).toEqual({ head: '', body: '' });
});

it('mounts host-configured paths, attaches document assets after publication, and isolates sites', async () => {
  const f = fixture({}); const target = app({});
  f.runtime.applySiteCookieConsent({ registration: registration({ app: target }), deps: f.deps, consent: f.deps.cookieConsent });
  await f.deps.cookieConsent.refresh?.();
  expect([...target.routes.keys()]).toEqual(['GET /consent/client-0123456789ab.min.js', 'GET /consent/extensions.js', 'GET /consent/load.js',
    'GET /diagnostics.js', 'GET /consent/context', 'POST /consent', 'COLLECTOR /consent/p']);
  const response = reply({}); const next = vi.fn();
  await target.readiness[0]!({ request: request({}), response, next });
  expect(response.assets).toBeTypeOf('function'); expect(next).toHaveBeenCalledOnce();
  const client = reply({}); await target.routes.get('GET /consent/client-0123456789ab.min.js')!({ request: request({}), response: client, next });
  expect(client.headers).toEqual({ 'Content-Type': 'text/javascript', 'Cache-Control': 'public, max-age=31536000, immutable' });
  expect(client.body).toEqual(new Uint8Array([1, 2]));
  const other: Deps = { ...f.deps, cookieConsent: { regionResolvers: async () => [] }, policy: async () => ({ ...policy, enabled: false }) };
  f.runtime.applySiteCookieConsent({ registration: registration({ app: app({}) }), deps: other, consent: other.cookieConsent }); await other.cookieConsent.refresh?.();
  expect((await f.runtime.readSiteVisitorConsent({ deps: other, req: request({}) })).analyticsLevel).toBe('anonymous');
  expect((await f.runtime.readSiteVisitorConsent({ deps: f.deps, req: request({}) })).analyticsLevel).toBe('none');
});

it('creates receipts through host ids/storage and rechecks withdrawal against the same store', async () => {
  const f = fixture({}); const target = app({});
  f.runtime.applySiteCookieConsent({ registration: registration({ app: target }), deps: f.deps, consent: f.deps.cookieConsent }); await f.deps.cookieConsent.refresh?.();
  const response = reply({});
  await target.routes.get('POST /consent')!({ request: request({ method: 'POST', headers: { origin: 'https://site.example', 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify({ policy: 'p42', action: 'accept' })) }), response, next: vi.fn() });
  expect(response.code).toBe(201); expect(response.body).toBe('{"id":"receipt_created_123"}');
  expect(f.records.get('receipt_created_123')).toMatchObject({ policyVersion: 'p42', choices: { analytics: true }, gpc: false });
  const proof = { receiptId: 'receipt_created_123', policyVersion: 'p42' };
  expect(await f.runtime.siteReceiptAllowsAnalytics({ deps: f.deps, proof })).toBe(true);
  f.records.delete(proof.receiptId);
  expect(await f.runtime.siteReceiptAllowsAnalytics({ deps: f.deps, proof })).toBe(false);
  expect(f.store.read).toHaveBeenLastCalledWith({ id: proof.receiptId });
});

it('omits collectors and diagnostics from export assets while preserving local declarations', async () => {
  const f = fixture({}); const adapters = vi.fn(() => []);
  f.deps.consentAdapters = adapters; f.deps.cookieConsent.scriptDeclarations = async () => ({ scripts: [{ src: '/plugin.js', consent: ['analytics'] }], problems: [] });
  f.runtime.applySiteCookieConsent({ registration: registration({ app: app({}) }), deps: f.deps, consent: f.deps.cookieConsent }); await f.deps.cookieConsent.refresh?.();
  const assets = await f.runtime.siteConsentDocumentAssets({ deps: f.deps, request: request({ exporting: true }), scripts: [] });
  const html = assets.head + assets.body;
  expect(html).not.toContain('"context"'); expect(html).not.toContain('"plugins"');
  expect(f.diagnosticsEnabled).not.toHaveBeenCalled(); expect(adapters).not.toHaveBeenCalled();
  expect(await f.runtime.siteConsentExportAssets({ deps: f.deps })).toEqual(['/consent/client-0123456789ab.min.js', '/consent/extensions.js', '/plugin.js']);
});

it.each(['POST /consent', 'GET /consent/context', 'GET /consent/load.js'])('redacts %s failures even if reporting fails', async path => {
  const f = fixture({}); const target = app({});
  f.deps.policy = async () => { throw new Error('PRIVATE_BACKEND_DETAIL'); };
  f.host.theme = () => { throw new Error('PRIVATE_THEME_DETAIL'); };
  f.reportFailure.mockImplementation(() => { throw new Error('PRIVATE_REPORTER_DETAIL'); });
  f.runtime.applySiteCookieConsent({ registration: registration({ app: target }), deps: f.deps, consent: f.deps.cookieConsent });
  const response = reply({});
  await target.routes.get(path)!({ request: request({ method: path.startsWith('POST') ? 'POST' : 'GET' }), response, next: vi.fn() });
  expect(response.code).toBe(503); expect(JSON.stringify(response.body)).not.toMatch(/PRIVATE_/);
  expect(f.reportFailure).toHaveBeenCalledOnce(); expect(f.host.diagnosticFailure).toHaveBeenCalledOnce();
});

it('reads a denied proof cookie once and never returns a proof for an old policy', async () => {
  const f = fixture({}); const target = app({});
  f.runtime.applySiteCookieConsent({ registration: registration({ app: target }), deps: f.deps, consent: f.deps.cookieConsent }); await f.deps.cookieConsent.refresh?.();
  const cookie = CONSENT_COOKIE + '=' + encodeURIComponent(JSON.stringify({ v: 1, p: 'p42', t: Date.parse('2026-11-24T00:00:00Z'), a: 'reject',
    c: { functional: false, analytics: false, marketing: false }, r: 'receipt_created_123' }));
  const header = vi.fn(({ name }: { name: string }) => name === 'cookie' ? cookie : undefined);
  expect(await f.runtime.readSiteAnalyticsProof({ deps: f.deps, req: request({ header }) })).toBeUndefined();
  expect(header.mock.calls.filter(([input]) => input.name === 'cookie')).toHaveLength(1);
  expect(await f.runtime.siteReceiptAllowsAnalytics({ deps: f.deps, proof: { receiptId: 'receipt_created_123', policyVersion: 'old' } })).toBe(false);
  expect(f.store.read).not.toHaveBeenCalled();
});


it('gates collectors before delivery and preserves their mounted path and raw response headers', async () => {
  const f = fixture({}); const target = app({});
  const handle = vi.fn(async () => ({ status: 202, body: 'accepted', contentType: 'text/plain', cacheControl: 'public, max-age=60' }));
  f.deps.consentAdapters = ({ base }) => [{ adapter: { id: 'metrics', kind: 'consent-adapter', category: 'analytics' }, http: { path: `${base}/metrics`, handle } }];
  f.runtime.applySiteCookieConsent({ registration: registration({ app: target }), deps: f.deps, consent: f.deps.cookieConsent }); await f.deps.cookieConsent.refresh?.();
  const route = target.routes.get('COLLECTOR /consent/p')!;
  const denied = reply({});
  await route({ request: request({ method: 'POST', path: '/metrics/collect', headers: { origin: 'https://elsewhere.example' } }), response: denied, next: vi.fn() });
  expect(denied.code).toBe(403); expect(handle).not.toHaveBeenCalled();
  const cookie = CONSENT_COOKIE + '=' + encodeURIComponent(JSON.stringify({ v: 1, p: 'p42', t: Date.parse('2026-11-24T00:00:00Z'), a: 'accept',
    c: { functional: true, analytics: true, marketing: true }, r: 'receipt_created_123' }));
  const accepted = reply({});
  await route({ request: request({ method: 'POST', path: '/metrics/collect', headers: { origin: 'https://site.example', cookie } }), response: accepted, next: vi.fn() });
  expect(handle).toHaveBeenCalledWith({ method: 'POST', path: '/collect', body: new Uint8Array(), contentType: 'application/octet-stream', analyticsLevel: 'full' });
  expect(accepted.code).toBe(202); expect(accepted.body).toBe('accepted');
  expect(accepted.headers).toEqual({ 'Content-Type': 'text/plain', 'Cache-Control': 'private, no-store' });
  expect(f.createLimiter.mock.results[1]!.value.check).toHaveBeenCalledWith({ key: '127.0.0.1' });
});

it('mounts through four bound ports with separate receipt and collector limits', () => {
  const f = fixture({});
  const registration = {
    mountGet: vi.fn<SiteConsentRegistrationPorts<ConsentRequestFacts, Reply>['mountGet']>(),
    mountReceiptPost: vi.fn<SiteConsentRegistrationPorts<ConsentRequestFacts, Reply>['mountReceiptPost']>(),
    mountCollector: vi.fn<SiteConsentRegistrationPorts<ConsentRequestFacts, Reply>['mountCollector']>(),
    mountReadiness: vi.fn<SiteConsentRegistrationPorts<ConsentRequestFacts, Reply>['mountReadiness']>(),
  };
  f.runtime.applySiteCookieConsent({ registration, deps: f.deps, consent: f.deps.cookieConsent });
  expect(registration.mountGet.mock.calls.map(([input]) => input.path)).toEqual([
    '/consent/client-0123456789ab.min.js', '/consent/extensions.js', '/consent/load.js', '/diagnostics.js', '/consent/context',
  ]);
  expect(registration.mountReceiptPost).toHaveBeenCalledOnce();
  expect(registration.mountReceiptPost).toHaveBeenCalledWith({ path: '/consent', bodyLimit: '4kb', handle: expect.any(Function) });
  expect(registration.mountCollector).toHaveBeenCalledOnce();
  expect(registration.mountCollector).toHaveBeenCalledWith({ path: '/consent/p', bodyLimit: '256kb', handle: expect.any(Function) });
  expect(registration.mountReadiness).toHaveBeenCalledOnce();
  expect(registration.mountReadiness).toHaveBeenCalledWith({ handle: expect.any(Function) });
});

it('holds authored tracking and both eager and lazy video frames through a failed initial policy read', async () => {
  const f = fixture({});
  f.deps.policy = async () => { throw new Error('Publication unavailable'); };
  f.runtime.applySiteCookieConsent({ registration: registration({ app: app({}) }), deps: f.deps, consent: f.deps.cookieConsent });
  const tag = '<script src="//bat.bing.com/bat.js"></script>';
  const html = tag + '<iframe src="https://player.vimeo.com/video/42"></iframe>'
    + '<iframe data-src="//www.youtube.com/embed/abc" data-consent-category="marketing"></iframe>';
  const input = { deps: f.deps, request: request({}), scripts: [{ src: 'https://bat.bing.com/other.js' }], html };
  const expected = {
    head: '', body: '',
    html: '<template data-jini-held-script="marketing">' + tag + '</template>'
      + `<iframe data-src="https://player.vimeo.com/video/42" data-jini-consent='["functional"]'></iframe>`
      + `<iframe data-src="//www.youtube.com/embed/abc" data-jini-consent='["functional","marketing"]'></iframe>`,
  };
  expect(await f.runtime.siteConsentDocumentAssets(input)).toEqual(expected);
  expect(await f.runtime.siteConsentDocumentAssets({ ...input, static: true })).toEqual(expected);
  expect(f.deps.cookieConsent.embedConsentOff?.()).toBe(false);
});
