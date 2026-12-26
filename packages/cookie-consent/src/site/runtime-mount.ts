import type { SiteCookieConsentDeps } from '@jini-ai/core/contracts/headless/site-cookie-consent';
import type { ConsentRuntimeContext } from './runtime-ports.js';
import type { createConsentReadBindings } from './runtime-read.js';
import type { ConsentClientAsset, ConsentDocumentDeps, ConsentLimiter, SiteConsentRegistrationPorts } from './runtime-ports.js';
import type { ReceiptPorts } from '../server/receipt.js';
import { consentFailure, mountConsentContext, mountConsentDiagnostics, mountConsentLoader } from './runtime-exchange.js';

export interface ConsentRuntimeMount<Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps> {
  registration: SiteConsentRegistrationPorts<Request, Response>; deps: Deps; consent: SiteCookieConsentDeps;
  context: ConsentRuntimeContext<Deps, Request, Response, DocDeps>;
  reads: ReturnType<typeof createConsentReadBindings<Deps, Request, Response, DocDeps>>;
}

/** Routes and a construction-time snapshot only; no page-response capture or cookie work. */
export function mountConsentRuntime<Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps>(
  mount: ConsentRuntimeMount<Deps, Request, Response, DocDeps>, { client }: { client?: ConsentClientAsset } = {},
): void {
  const { registration, deps, consent, context: { host, config, http, owner }, reads } = mount;
  http.applySiteCookieConsent({
    install: () => owner.siteDocumentState({ consent,
      client: () => client ?? http.loadClient({ load: () => host.loadClient({}), hash: body => host.hashClient({ body }), diagnosticUnavailable: '[diagnostic unavailable]',
        formatError: error => host.formatError({ error }), warn: diagnostic => host.warn({ asset: 'client', diagnostic }),
      }),
      readPolicy: () => host.readPolicy({ deps }), readDeclarations: () => consent.scriptDeclarations?.() ?? Promise.resolve({ scripts: [] }),
      policyFailure: error => host.policyFailure({ error }), declarationFailure: () => host.declarationFailure({}),
      exportAssets: () => reads.siteConsentExportAssets({ deps }), now: () => host.nowMs({ deps }),
    }),
    mountReadiness: () => registration.mountReadiness({ handle: ({ request, response, next }) => http.beforeRender({
      readPolicy: () => owner.documentPolicy({ consent }), attachAssets: () => host.attachAssets({ response, assets: input => reads.siteConsentDocumentAssets({ deps, request, ...input }) }), next,
    }) }),
    mountClient: asset => mountConsentAsset({ mount, path: asset.src, body: asset.body, cache: 'public, max-age=31536000, immutable' }),
    loadExtension: () => host.loadExtension({}), mountExtension: body => mountConsentAsset({ mount, path: config.extensionSrc, body, cache: 'public, max-age=60' }),
    extensionFailure: { diagnosticUnavailable: '[diagnostic unavailable]', formatError: error => host.formatError({ error }), warn: diagnostic => host.warn({ asset: 'extension', diagnostic }) },
    mountStaticThemeLoader: () => mountConsentLoader(mount), mountDiagnostics: () => mountConsentDiagnostics(mount), mountContext: () => mountConsentContext(mount),
    openReceiptStore: () => host.openReceiptStore({ deps }), createReceiptLimiter: () => host.createLimiter({ deps, purpose: 'receipt' }),
    createCollectorLimiter: () => host.createLimiter({ deps, purpose: 'collector' }), receiptBodyLimit: config.receiptBodyLimit, pluginBodyLimit: config.pluginBodyLimit,
    mountReceipts: input => mountConsentReceipts({ mount, ...input }), mountPluginHttp: input => mountConsentPlugins({ mount, ...input }),
  });
}

function mountConsentAsset<Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps>({ mount, path, body, cache }: {
  mount: ConsentRuntimeMount<Deps, Request, Response, DocDeps>; path: string; body: Uint8Array; cache: string;
}, _optional = {}): void {
  const { registration, context: { host } } = mount;
  registration.mountGet({ path, handle: ({ response }) => {
    const reply = host.reply({ response }); reply.type({ contentType: 'text/javascript' }); reply.set({ name: 'Cache-Control', value: cache }); reply.send({ body });
  } });
}

/** Receipt ids must be unguessable; a host's time-ordered entity id generator is unsuitable. */
function mountConsentReceipts<Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps>({ mount, store, limiter, bodyLimit }: {
  mount: ConsentRuntimeMount<Deps, Request, Response, DocDeps>; store: ReceiptPorts['store']; limiter: ConsentLimiter; bodyLimit: string;
}, _optional = {}): void {
  const { registration, deps, context: { host, config, http } } = mount;
  registration.mountReceiptPost({ path: config.endpoint, bodyLimit, handle: ({ request, response }) => http.receipts({
    readPolicy: () => host.readPolicy({ deps }), request: () => {
      const facts = host.request({ request });
      return http.toWebRequest({ body: facts.body, header: name => facts.header({ name }), originalUrl: facts.originalUrl, origin: facts.origin, method: facts.method });
    },
    store, now: () => host.nowMs({ deps }), ids: () => host.receiptId({}), allow: async () => (await limiter.check({ key: host.rateLimitKey({ request }) })).allowed,
    write: result => {
      const reply = host.reply({ response }); reply.status({ code: result.status });
      for (const [name, value] of Object.entries(result.headers)) reply.set({ name, value });
      reply.send({ body: result.body });
    },
    failure: consentFailure({ mount, response, operation: 'consent:save' }),
  }) });
}

/** Plugin assets and collectors. A collector POST is accepted only from this site and only while the
 * visitor's stored choice allows that adapter's category. @complexity O(plugins) per request. */
function mountConsentPlugins<Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps>({ mount, limiter, bodyLimit }: {
  mount: ConsentRuntimeMount<Deps, Request, Response, DocDeps>; limiter: ConsentLimiter; bodyLimit: string;
}, _optional = {}): void {
  const { registration, deps, reads, context: { host, config, http } } = mount;
  registration.mountCollector({ path: config.pluginBase, bodyLimit, handle: ({ request, response, next }) => {
    const facts = host.request({ request }); const reply = host.reply({ response });
    return http.pluginHttp({ facts: { get method() { return facts.method; }, get path() { return facts.path; }, get body() { return facts.body; },
      get contentType() { return facts.header({ name: 'content-type' }); }, get origin() { return facts.header({ name: 'origin' }); } },
      plugins: () => reads.siteConsentPlugins({ deps }), siteOrigin: () => facts.origin, readState: () => reads.readSiteVisitorConsent({ deps, req: request }),
      // Receipts and collectors use the same key, e.g. an IPv6 /64, so address rotation shares a budget.
      rateAllowed: async () => (await limiter.check({ key: host.rateLimitKey({ request }) })).allowed,
      reportFailure: error => {
        try { host.reportFailure({ response, error, operation: 'consent:collector' }); }
        catch { host.diagnosticFailure({ operation: 'consent:collector' }); }
      },
      writer: { setHeader: (name, value) => reply.setHeader({ name, value }), status: code => reply.status({ code }), end: body => reply.end({ body }) }, next,
    });
  } });
}
