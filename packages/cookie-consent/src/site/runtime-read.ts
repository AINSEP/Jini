import type { ConsentRecord } from '../server/receipt.js';
import type { ConsentAnalyticsProof } from '@jini-ai/core/contracts/site/cookie-consent';
import { siteConsentDocumentAssets, siteConsentExportAssets, documentPlugins } from './document-assets.js';
import type { ConsentRuntimeContext } from './runtime-ports.js';
import type { ConsentAssetInput, ConsentDocumentDeps } from './runtime-ports.js';

/** Adapters of the analytics plugins attached to this site, mounted under one path each.
 * A plugin that throws or is not configured contributes nothing. @complexity O(plugins). */
export function createConsentReadBindings<App, Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps>(
  context: ConsentRuntimeContext<App, Deps, Request, Response, DocDeps>, _optional = {},
) {
  const { host, http, owner, config } = context;
  const plugins = ({ deps }: { deps: ConsentDocumentDeps }, _optional = {}) => deps.consentAdapters?.({ base: config.pluginBase }) ?? [];
  const readVisitor = createVisitorConsentReader(context);
  return {
    siteConsentPlugins: plugins, readSiteVisitorConsent: readVisitor, ...createConsentDocumentBindings(context),
    /** Detached delivery recheck, the old engine's rule: the receipt is still active (a later choice retires
     * it), names the current policy, grants analytics without GPC and is within the choice lifetime. A forged
     * or withdrawn receipt id never delivers. @complexity O(1): one policy read and one receipt read. */
    siteReceiptAllowsAnalytics: ({ deps, proof }: { deps: Deps; proof: ConsentAnalyticsProof }, _optional = {}) => http.receiptAllowsAnalytics({
      proof, readSnapshot: () => owner.documentPolicy({ consent: deps.cookieConsent }),
      snapshotUnavailable: ({ config }) => owner.unavailableDocumentPolicy({ consent: deps.cookieConsent, config }),
      readPolicyVersion: async () => (await host.readPolicy({ deps })).policyVersion,
      readReceipt: async ({ id }) => (await host.openReceiptStore({ deps }).read?.({ id }) ?? null) as Partial<ConsentRecord> | null, nowMs: () => host.nowMs({ deps }),
    }),
    /** The old engine's analytics proof shape (receipt id + policy), from the new cookie. Undefined unless
     * analytics is allowed and a server receipt exists. @complexity O(cookie header). */
    readSiteAnalyticsProof: ({ deps, req }: { deps: Deps; req: Request }, _optional = {}) => http.readAnalyticsProof({
      readState: () => readVisitor({ deps, req }), cookieHeader: () => host.request({ request: req }).header({ name: 'cookie' }),
    }),
  };
}

/** The server gate: what this visitor may run right now (GPC/DNT applied, durable rule: an
 * unconfirmed grant is not allowed). A failed policy read allows nothing. @complexity O(cookie header). */
function createVisitorConsentReader<App, Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps>(
  { host, http, owner }: ConsentRuntimeContext<App, Deps, Request, Response, DocDeps>, _optional = {},
) {
  return ({ deps, req }: { deps: Deps; req: Request }, _optional = {}) => http.readVisitorConsent({
    readSnapshot: () => owner.documentPolicy({ consent: deps.cookieConsent }),
    snapshotUnavailable: ({ config }) => owner.unavailableDocumentPolicy({ consent: deps.cookieConsent, config }),
    readPolicy: () => host.readPolicy({ deps }), facts: () => {
      const facts = host.request({ request: req });
      return { get cookieHeader() { return facts.header({ name: 'cookie' }); }, get secGpc() { return facts.header({ name: 'sec-gpc' }) ?? null; },
        get dnt() { return facts.header({ name: 'dnt' }) ?? null; }, get nowMs() { return host.nowMs({ deps }); } };
    },
  });
}

/** Document construction consumes data, never a completed response body. */
function createConsentDocumentBindings<App, Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps>(
  { host, config, owner }: ConsentRuntimeContext<App, Deps, Request, Response, DocDeps>, _optional = {},
) {
  return {
    siteConsentDocumentAssets: ({ deps, request, ...input }: { deps: DocDeps; request: Request } & ConsentAssetInput, _optional = {}) => siteConsentDocumentAssets({
      readPolicy: () => owner.documentPolicy({ consent: deps.cookieConsent }), readDeclarations: () => owner.documentDeclarations({ consent: deps.cookieConsent }),
      hasConsent: Boolean(deps.cookieConsent), preview: () => host.request({ request }).preview, exporting: () => host.request({ request }).exporting,
      plugins: ({ live }) => documentPlugins({ live, adapters: () => deps.consentAdapters?.({ base: config.pluginBase }).map(item => item.adapter) ?? [],
        browserPlugins: () => deps.cookieConsent?.browserPlugins?.() ?? Promise.resolve([]),
        diagnosticsEnabled: () => host.diagnosticsEnabled({ deps }), diagnostics: () => host.diagnosticsContribution({}),
      }),
      ...input, clientSrc: owner.client({ consent: deps.cookieConsent })?.src, extensionSrc: config.extensionSrc, loaderSrc: config.loaderSrc, endpoint: config.endpoint,
    }),
    /** JSON declaration URLs are invisible to an HTML crawler. No live collectors enter an export. */
    siteConsentExportAssets: ({ deps }: { deps: Pick<ConsentDocumentDeps, 'cookieConsent'> }, _optional = {}) => siteConsentExportAssets({
      readPolicy: () => owner.documentPolicy({ consent: deps.cookieConsent }), readDeclarations: () => owner.documentDeclarations({ consent: deps.cookieConsent }),
      hasConsent: () => Boolean(deps.cookieConsent), client: () => owner.client({ consent: deps.cookieConsent }), extensionSrc: config.extensionSrc,
    }),
  };
}
