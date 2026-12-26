import { handleReceipt, type ReceiptPorts } from "../server/receipt.js";
import { resolveRegion } from "../server/region.js";
import type { DocumentState } from "./document-state.js";
import { staticConsentLoaderScript } from "./document-assets.js";
import type { DeclaredScript, RegionResolver } from "@jini-ai/core/contracts/site/cookie-consent";
import type { ConsentConfig, ConsentState } from '@jini-ai/core/contracts/site/cookie-consent';
import type { ConsentPluginHttp } from '@jini-ai/core/contracts/headless/site-cookie-consent';
import { siteBannerMode } from './cookie-consent.js';
import { analyticsProof, collectorDecision, matchConsentPluginHttp, readVisitorConsent, receiptAllowsAnalytics } from './http-decisions.js';

type ConsentAssetFailure = { diagnosticUnavailable: string; formatError: (error: unknown) => string; warn: (diagnostic: string) => void };

function warnConsentAssetFailure({ failure, error }: { failure: ConsentAssetFailure; error: unknown }): void {
  let diagnostic = failure.diagnosticUnavailable;
  try { diagnostic = failure.formatError(error); } catch { /* Preserve the original failure when formatting fails. */ }
  failure.warn(diagnostic);
}

function loadClient(input: { endpoint: string; load: () => Uint8Array; hash: (body: Uint8Array) => string } & ConsentAssetFailure, _optional = {}) {
      try {
        const body = input.load();
        const hash = input.hash(body).slice(0, 12);
        return { body, src: `${input.endpoint}/client-${hash}.min.js` };
      } catch (error) {
        warnConsentAssetFailure({ failure: input, error });
        return undefined;
      }
    }

type PluginHttpWriter = { setHeader: (name: string, value: string) => void; status: (code: number) => void; end: (body?: string | Uint8Array) => void };

function writePluginHttpResponse({ writer, facts, result }: {
  writer: PluginHttpWriter; facts: { method: string }; result: Awaited<ReturnType<ConsentPluginHttp['handle']>>;
}): void {
  if (result.contentType) writer.setHeader('Content-Type', result.contentType);
  writer.setHeader('Cache-Control', facts.method === 'GET' && result.cacheControl ? result.cacheControl : 'private, no-store');
  writer.status(result.status); writer.end(result.body);
}

async function mountPluginHttp({ pluginBase, facts, plugins, siteOrigin, readState, rateAllowed, writer, next, reportFailure }: {
      pluginBase: string; facts: { method: string; path: string; body: Uint8Array; contentType: string | undefined; origin: string | undefined };
      plugins: Parameters<typeof matchConsentPluginHttp>[0]['plugins']; siteOrigin: () => string;
      readState: () => Promise<ConsentState>; rateAllowed: () => Promise<boolean>;
      writer: PluginHttpWriter; next: () => void; reportFailure?: (error: unknown) => void;
    }, _optional = {}): Promise<void> {
      const full = pluginBase + facts.path;
      const plugin = matchConsentPluginHttp({ plugins, full });
      if (!plugin) { next(); return; }
      try {
        const decision = facts.method === 'GET' ? undefined : await collectorDecision({ origin: facts.origin, siteOrigin, adapter: plugin.adapter, readState, rateAllowed });
        if (decision?.status) { writer.status(decision.status); writer.end(); return; }
        const result = await plugin.http.handle({ method: facts.method, path: full.slice(plugin.http.path.length), body: facts.body,
          contentType: facts.contentType ?? 'application/octet-stream', ...(decision && { analyticsLevel: decision.analyticsLevel }) });
        writePluginHttpResponse({ writer, facts, result });
      } catch (error) {
        try { reportFailure?.(error); }
        finally { writer.status(502); writer.end(); }
      }
    }

type ConsentHttpFailure = { report: (error: unknown) => { errorId?: string }; diagnosticFailure: () => void; write: (errorId: string | undefined) => void };

/** Report before writing; a failed reporter still uses the route's own fallback response. */
function respondToConsentFailure({ failure, error }: { failure: ConsentHttpFailure; error: unknown }): void {
  let errorId: string | undefined;
  try { ({ errorId } = failure.report(error)); } catch { failure.diagnosticFailure(); }
  failure.write(errorId);
}

async function mountReceipts(input: {
      readPolicy: () => Promise<ConsentConfig>; request: () => Request; store: ReceiptPorts['store'];
      now: ReceiptPorts['now']; ids: ReceiptPorts['ids']; allow: () => Promise<boolean>;
      write: (required: { status: number; headers: Record<string, string>; body: string }) => void;
      failure: ConsentHttpFailure;
    }, _optional = {}): Promise<void> {
      try {
        const config = await input.readPolicy();
        const response = await handleReceipt({ request: input.request(), ports: {
          store: input.store, policy: () => config.policyVersion, now: input.now,
          // Receipt ids must be unguessable; the site's time-ordered id generator is not.
          ids: input.ids,
        } }, { regionMode: config.regionMode === 'opt-in' ? 'opt-in' : 'auto', allow: input.allow,
          reportRetirementFailure: error => {
            try { input.failure.report(error); }
            catch { input.failure.diagnosticFailure(); }
          },
        });
        input.write({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
      } catch (error) {
        respondToConsentFailure({ failure: input.failure, error });
      }
    }

async function mountContext(input: {
      readPolicy: () => Promise<ConsentConfig | null>; resolvers: () => Promise<readonly RegionResolver[]>;
      request: Parameters<typeof resolveRegion>[0]['request']; setRegionCookie: (hint: 'us' | 'strict') => void; clearLegacyCookie: () => void;
      setCache: (value: string) => void; json: (body: unknown) => void; failure: ConsentHttpFailure; unavailable: () => Error;
    }, _optional = {}): Promise<void> {
      input.setCache('private, no-store');
      try {
        const config = await input.readPolicy();
        if (!config) throw input.unavailable();
        const enabled = siteBannerMode({ config }) !== 'off';
        if (enabled) {
          const hint = await resolveRegion({ resolvers: await input.resolvers(), request: input.request });
          input.setRegionCookie(hint);
          input.clearLegacyCookie();
        }
        input.json({ enabled, policy: config.policyVersion, regionMode: config.regionMode === 'opt-in' ? 'opt-in' : 'auto' });
      } catch (error) {
        respondToConsentFailure({ failure: input.failure, error });
      }
    }

async function mountStaticThemeLoader(input: {
      readThemeId: (() => Promise<string>) | undefined;
      resolveTheme: (required: { activeThemeId: string }) => { manifest: { scripts?: readonly DeclaredScript[] } } | string | null;
      noThemeId: string;
      assets: (scripts: readonly DeclaredScript[]) => Promise<{ head: string; body: string }>;
      exporting: () => boolean; write: (body: string) => void; failure: ConsentHttpFailure;
    }, _optional = {}): Promise<void> {
      try {
        const theme = input.readThemeId ? input.resolveTheme({ activeThemeId: await input.readThemeId() }) : null;
        const scripts = theme && theme !== input.noThemeId ? (theme as { manifest: { scripts?: readonly DeclaredScript[] } }).manifest.scripts ?? [] : [];
        const assets = await input.assets(scripts);
        input.write(staticConsentLoaderScript({ ...assets, exporting: input.exporting() }));
      } catch (error) {
        respondToConsentFailure({ failure: input.failure, error });
      }
    }

function applySiteCookieConsent(input: {
      install: () => DocumentState; mountReadiness: () => void;
      mountClient: (client: NonNullable<DocumentState['client']>) => void;
      loadExtension: () => Uint8Array; mountExtension: (bytes: Uint8Array) => void; extensionFailure: ConsentAssetFailure;
      mountStaticThemeLoader: () => void; mountDiagnostics: () => void; mountContext: () => void;
      openReceiptStore: () => ReceiptPorts['store'];
      createReceiptLimiter: () => { check: (required: { key: string }) => Promise<{ allowed: boolean }> };
      createCollectorLimiter: () => { check: (required: { key: string }) => Promise<{ allowed: boolean }> };
      receiptBodyLimit: string; pluginBodyLimit: string;
      mountReceipts: (required: { store: ReceiptPorts['store']; limiter: { check: (required: { key: string }) => Promise<{ allowed: boolean }> }; bodyLimit: string }) => void;
      mountPluginHttp: (required: { limiter: { check: (required: { key: string }) => Promise<{ allowed: boolean }> }; bodyLimit: string }) => void;
    }, _optional = {}): void {
      const { client } = input.install();
      input.mountReadiness();
      if (client) input.mountClient(client);
      try { input.mountExtension(input.loadExtension()); } catch (error) {
        warnConsentAssetFailure({ failure: input.extensionFailure, error });
      }
      input.mountStaticThemeLoader();
      input.mountDiagnostics();
      input.mountContext();
      const receiptLimiter = input.createReceiptLimiter();
      const store = input.openReceiptStore();
      input.mountReceipts({ store, limiter: receiptLimiter, bodyLimit: input.receiptBodyLimit });
      const collectorLimiter = input.createCollectorLimiter();
      input.mountPluginHttp({ limiter: collectorLimiter, bodyLimit: input.pluginBodyLimit });
    }

export function createSiteConsentHttp(required: { endpoint: string; pluginBase: string; regionCookieName: string; legacyCookieName: string }, _optional = {}) {
  return {
    readVisitorConsent, receiptAllowsAnalytics, toWebRequest,
    beforeRender: async (input: { readPolicy: () => Promise<ConsentConfig | null>; attachAssets: () => void; next: () => void }) => {
      // Resolve the cached publication before widget rendering; consent-off pages have no activation runtime.
      await input.readPolicy();
      input.attachAssets();
      input.next();
    },
    setRegionCookie: (input: Omit<Parameters<typeof setRegionCookie>[0], 'name'>) => setRegionCookie({ ...input, name: required.regionCookieName }),
    clearLegacyCookie: (input: Omit<Parameters<typeof clearLegacyCookie>[0], 'name'>) => clearLegacyCookie({ ...input, name: required.legacyCookieName }),
    readAnalyticsProof: async (input: { readState: () => Promise<ConsentState>; cookieHeader: () => string | undefined }) =>
      analyticsProof({ state: await input.readState(), get cookieHeader() { return input.cookieHeader(); } }),
    loadClient: (input: Omit<Parameters<typeof loadClient>[0], 'endpoint'>) => loadClient({ ...input, endpoint: required.endpoint }),
    pluginHttp: (input: Omit<Parameters<typeof mountPluginHttp>[0], 'pluginBase'>) => mountPluginHttp({ ...input, pluginBase: required.pluginBase }),
    diagnostics: async (input: { enabled: () => Promise<boolean>; setCache: (cache: string) => void; missing: () => void; send: () => void }) => {
      input.setCache('private, no-store');
      if (!(await input.enabled())) { input.missing(); return; }
      input.send();
    },
    receipts: mountReceipts, context: mountContext, staticThemeLoader: mountStaticThemeLoader, applySiteCookieConsent,
  };
}

function toWebRequest(required: {
  header: (name: string) => string | undefined; originalUrl: string; origin: string; method: string; body: Uint8Array;
}, _optional = {}): Request {
  const headers = new Headers();
  for (const name of ['origin', 'content-type', 'content-length', 'cookie', 'sec-gpc', 'dnt']) {
    const value = required.header(name);
    if (value !== undefined) headers.set(name, value);
  }
  return new Request(new URL(required.originalUrl, required.origin), { method: required.method, headers, body: new Uint8Array(required.body) });
}

/** Region persistence is only reached for an enabled consent banner, never anonymous analytics. */
function setRegionCookie(required: {
  name: string; cookieHeader: string | undefined; secure: boolean; origin: string; hint: 'us' | 'strict';
  cookie: (name: string, value: string, options: { path: string; sameSite: 'lax'; secure: boolean; maxAge: number }) => void;
  clearCookie: (name: string, options: { path: string }) => void;
}, _optional = {}): void {
  const current = required.cookieHeader?.match(new RegExp(`(?:^|;\\s*)${required.name}=([^;]*)`))?.[1];
  const secure = required.secure || required.origin.startsWith('https:');
  if (required.hint === 'us' && current !== 'us') required.cookie(required.name, 'us', { path: '/', sameSite: 'lax', secure, maxAge: 86_400_000 });
  if (required.hint === 'strict' && current !== undefined) required.clearCookie(required.name, { path: '/' });
}

/** Only this engine retires the old host-only HttpOnly cookie; its receipt id proves no new categories. */
function clearLegacyCookie(required: {
  name: string; cookieHeader: string | undefined;
  clearCookie: (name: string, options: { path: string; httpOnly: true; sameSite: 'lax' }) => void;
}, _optional = {}): void {
  if (new RegExp(`(?:^|;\\s*)${required.name}=`).test(required.cookieHeader ?? '')) required.clearCookie(required.name, { path: '/', httpOnly: true, sameSite: 'lax' });
}

// Public helpers share the same decisions used by the mounted routes.
export { matchConsentPluginHttp, collectorDecision, readVisitorConsent, receiptAllowsAnalytics, analyticsProof } from './http-decisions.js';
