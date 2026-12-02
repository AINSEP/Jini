import { vi } from 'vitest';
import type { SiteCookieConsentDeps } from '@jini-ai/core/contracts/headless/site-cookie-consent';
import type { ConsentConfig } from '@jini-ai/core/contracts/site/cookie-consent';
import type { ConsentRecord } from '../../server/receipt.js';
import { createSiteConsentRuntime, type ConsentRequestFacts, type SiteConsentRuntimeHost, type SiteConsentRegistrationPorts } from '../runtime.js';
import type { ConsentDocumentDeps, ConsentHandler, ConsentReply } from '../runtime-ports.js';

export const policy: ConsentConfig = { enabled: true, regionMode: 'opt-in', policyVersion: 'p42', privacyPolicyUrl: '/privacy',
  title: 'Preferences', message: 'Choose optional scripts', acceptLabel: 'Accept', rejectLabel: 'Reject', preferencesLabel: 'Settings' };
export type App = { routes: Map<string, ConsentHandler<ConsentRequestFacts, Reply>>; readiness: ConsentHandler<ConsentRequestFacts, Reply>[] };
export interface Reply { code: number; headers: Record<string, string>; body?: unknown; assets?: unknown }
export interface Deps extends ConsentDocumentDeps { cookieConsent: SiteCookieConsentDeps; policy: () => Promise<ConsentConfig> }
export const app = (_required: Record<string, never>, _optional = {}): App => ({ routes: new Map(), readiness: [] });
export const reply = (_required: Record<string, never>, _optional = {}): Reply => ({ code: 200, headers: {} });
export const request = ({ headers = {}, ...overrides }: Partial<ConsentRequestFacts> & { headers?: Record<string, string> } = {}, _optional = {}): ConsentRequestFacts => ({
  header: ({ name }) => headers[name], ip: '127.0.0.1', secure: true, origin: 'https://site.example', originalUrl: '/consent',
  method: 'GET', path: '/', body: new Uint8Array(), preview: false, exporting: false, ...overrides,
});
const writer = ({ response }: { response: Reply }, _optional = {}): ConsentReply => ({
  status: ({ code }) => { response.code = code; }, type: ({ contentType }) => { response.headers['Content-Type'] = contentType; },
  set: ({ name, value }) => { response.headers[name] = value; }, setHeader: ({ name, value }) => { response.headers[name] = value; }, json: ({ body }) => { response.body = body; }, send: ({ body }) => { response.body = body; },
  end: ({ body }) => { response.body = body; }, cookie: vi.fn(), clearCookie: vi.fn(),
});

/** Test transport binding: the runtime sees operations, never the target container. */
export function registration({ app }: { app: App }, _optional = {}): SiteConsentRegistrationPorts<ConsentRequestFacts, Reply> {
  return {
    mountGet: ({ path, handle }) => { app.routes.set(`GET ${path}`, handle); },
    mountReceiptPost: ({ path, handle }) => { app.routes.set(`POST ${path}`, handle); },
    mountCollector: ({ path, handle }) => { app.routes.set(`COLLECTOR ${path}`, handle); },
    mountReadiness: ({ handle }) => { app.readiness.push(handle); },
  };
}

export function fixture(_required: Record<string, never>, _optional = {}) {
  const records = new Map<string, ConsentRecord>();
  const store = { read: vi.fn(async ({ id }: { id: string }) => records.get(id) ?? null), save: vi.fn(async ({ record }: { record: ConsentRecord }) => { records.set(record.id, record); }) };
  const readPolicy = vi.fn(({ deps }: { deps: Deps }) => deps.policy());
  const diagnosticsEnabled = vi.fn(async () => false); const reportFailure = vi.fn(() => ({ errorId: 'incident-1' }));
  const createLimiter = vi.fn(() => ({ check: vi.fn(async () => ({ allowed: true })) })); const openReceiptStore = vi.fn(() => store);
  const host: SiteConsentRuntimeHost<Deps, ConsentRequestFacts, Reply> = {
    schedule: () => () => {}, readPolicy, nowMs: () => Date.parse('2026-11-24T00:00:00Z'), openReceiptStore, createLimiter,
    rateLimitKey: ({ request }) => request.ip ?? '', receiptId: () => 'receipt_created_123', loadClient: () => new Uint8Array([1, 2]),
    hashClient: () => '0123456789abcdef', loadExtension: () => new Uint8Array([3, 4]), request: ({ request }) => request, reply: writer,
    theme: () => ({ readThemeId: undefined, resolveTheme: () => null, noThemeId: 'none' }), diagnosticsEnabled,
    diagnosticsContribution: () => ({ id: 'diagnostics', kind: 'consent-adapter', src: '/diagnostics.js' }), diagnosticsModule: () => '/* diagnostics */',
    attachAssets: ({ response, assets }) => { response.assets = assets; },
    reportFailure,
    diagnosticFailure: vi.fn(), formatError: () => '[redacted]', warn: vi.fn(), policyFailure: vi.fn(), declarationFailure: vi.fn(),
  };
  const runtime = createSiteConsentRuntime({ host, config: { endpoint: '/consent', pluginBase: '/consent/p', extensionSrc: '/consent/extensions.js',
    loaderSrc: '/consent/load.js', regionCookieName: 'region', legacyCookieName: 'legacy', exportUnavailableWarning: 'Unpublished preferences',
    staticExportHeader: 'X-Static-Export', diagnosticsPath: '/diagnostics.js', receiptBodyLimit: '4kb', pluginBodyLimit: '256kb' } });
  const deps: Deps = { cookieConsent: { regionResolvers: async () => [] }, policy: async () => policy };
  return { host, runtime, deps, records, readPolicy, diagnosticsEnabled, reportFailure, store, createLimiter, openReceiptStore };
}
