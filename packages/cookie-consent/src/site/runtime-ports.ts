import type { ConsentPluginContribution, SiteCookieConsentDeps } from '@jini-ai/core/contracts/headless/site-cookie-consent';
import type { ConsentConfig, DeclaredScript, RawContribution } from '@jini-ai/core/contracts/site/cookie-consent';
import type { ReceiptPorts } from '../server/receipt.js';
import type { DocumentState } from './document-state.js';

export interface ConsentDocumentDeps {
  cookieConsent?: SiteCookieConsentDeps;
  consentAdapters?: (required: { base: string }) => readonly ConsentPluginContribution[];
}
export interface ConsentDocumentAssets { head: string; body: string; html?: string; reason?: string }
export type ConsentAssetInput = { html?: string; videoPlaceholder?: boolean; formNeedsConsent?: boolean; scripts: readonly DeclaredScript[]; static?: true };
export type ConsentClientAsset = NonNullable<DocumentState['client']>;
export type ConsentLimiter = { check: (required: { key: string }) => Promise<{ allowed: boolean }> };
export type ConsentHandler<Request, Response> = (required: { request: Request; response: Response; next: () => void }) => void | Promise<void>;

/** The transport supplies facts lazily: off-mode consent never reads a visitor cookie. */
export interface ConsentRequestFacts {
  header: (required: { name: string }) => string | undefined;
  readonly ip: string | null;
  readonly secure: boolean;
  readonly origin: string;
  readonly originalUrl: string;
  readonly method: string;
  readonly path: string;
  readonly body: Uint8Array;
  readonly preview: boolean;
  readonly exporting: boolean;
}
export interface ConsentReply {
  status: (required: { code: number }) => void;
  type: (required: { contentType: string }) => void;
  set: (required: { name: string; value: string }) => void;
  setHeader: (required: { name: string; value: string }) => void;
  json: (required: { body: unknown }) => void;
  send: (required: { body: string | Uint8Array }) => void;
  end: (required: { body?: string | Uint8Array | undefined }) => void;
  cookie: (required: { name: string; value: string; options: { path: string; sameSite: 'lax'; secure: boolean; maxAge: number } }) => void;
  clearCookie: (required: { name: string; options: { path: string; httpOnly?: true; sameSite?: 'lax' } }) => void;
}
export interface SiteConsentRuntimeConfig {
  trackers?: import('../contracts/trackers.js').TrackerOptions['trackers'];
  endpoint: string; pluginBase: string; extensionSrc: string; loaderSrc: string;
  regionCookieName: string; legacyCookieName: string; exportUnavailableWarning: string;
  staticExportHeader: string; diagnosticsPath: string; receiptBodyLimit: string; pluginBodyLimit: string;
}

/** Bound to a host transport before mounting. Collectors receive relative paths beneath their
 * prefix; the host chooses middleware and parsing without exposing its app or registration verbs. */
export interface SiteConsentRegistrationPorts<Request, Response> {
  mountGet: (required: { path: string; handle: ConsentHandler<Request, Response> }) => void;
  mountReceiptPost: (required: { path: string; bodyLimit: string; handle: ConsentHandler<Request, Response> }) => void;
  mountCollector: (required: { path: string; bodyLimit: string; handle: ConsentHandler<Request, Response> }) => void;
  mountReadiness: (required: { handle: ConsentHandler<Request, Response> }) => void;
}

/** All filesystem, framework, theme, diagnostics and scheduling choices belong to the host. */
export interface SiteConsentRuntimeHost<Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps = ConsentDocumentDeps> {
  schedule: (required: { run: () => void; delayMs: number }, optional?: Record<string, never>) => () => void;
  readPolicy: (required: { deps: Deps }) => Promise<ConsentConfig>;
  nowMs: (required: { deps: Deps }) => number;
  openReceiptStore: (required: { deps: Deps }) => ReceiptPorts['store'];
  createLimiter: (required: { deps: Deps; purpose: 'receipt' | 'collector' }) => ConsentLimiter;
  rateLimitKey: (required: { request: Request }) => string;
  receiptId: (required: Record<string, never>) => string;
  loadClient: (required: Record<string, never>) => Uint8Array;
  hashClient: (required: { body: Uint8Array }) => string;
  loadExtension: (required: Record<string, never>) => Uint8Array;
  request: (required: { request: Request }) => ConsentRequestFacts;
  reply: (required: { response: Response }) => ConsentReply;
  theme: (required: { deps: Deps }) => {
    readThemeId: (() => Promise<string>) | undefined;
    resolveTheme: (required: { activeThemeId: string }) => { manifest: { scripts?: readonly DeclaredScript[] } } | string | null;
    noThemeId: string;
  };
  diagnosticsEnabled: (required: { deps: DocDeps }) => Promise<boolean>;
  diagnosticsContribution: (required: Record<string, never>) => RawContribution;
  diagnosticsModule: (required: Record<string, never>) => string;
  attachAssets: (required: { response: Response; assets: (required: ConsentAssetInput) => Promise<ConsentDocumentAssets> }) => void;
  reportFailure: (required: { response: Response; error: unknown; operation: string }) => { errorId?: string };
  diagnosticFailure: (required: { operation: string }) => void;
  formatError: (required: { error: unknown }) => string;
  warn: (required: { asset: 'client' | 'extension'; diagnostic: string }) => void;
  policyFailure: (required: { error: unknown }) => void;
  declarationFailure: (required: Record<string, never>) => void;
}

export interface ConsentRuntimeContext<Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps> {
  host: SiteConsentRuntimeHost<Deps, Request, Response, DocDeps>;
  config: SiteConsentRuntimeConfig;
  http: ReturnType<typeof import('./http.js').createSiteConsentHttp>;
  owner: ReturnType<typeof import('./document-state.js').createSiteConsentDocumentOwner>;
}

