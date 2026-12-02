import { createSiteConsentHttp } from './http.js';
import { createSiteConsentDocumentOwner } from './document-state.js';
import { createConsentReadBindings } from './runtime-read.js';
import { mountConsentRuntime } from './runtime-mount.js';
import type { ConsentDocumentDeps, SiteConsentRuntimeConfig, SiteConsentRuntimeHost, SiteConsentRegistrationPorts } from './runtime-ports.js';
export type { ConsentDocumentDeps, ConsentReply, ConsentRequestFacts, SiteConsentRuntimeConfig, SiteConsentRuntimeHost, SiteConsentRegistrationPorts } from './runtime-ports.js';

/** One lifecycle per binding, with one publication snapshot per consent dependency object.
 * Mounting an inspection/export app never resets the live site's last good publication. */
export function createSiteConsentRuntime<Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps>(required: {
  host: SiteConsentRuntimeHost<Deps, Request, Response, DocDeps>; config: SiteConsentRuntimeConfig;
}, _optional = {}) {
  const context = { ...required, http: createSiteConsentHttp(required.config), owner: createSiteConsentDocumentOwner({
    schedule: (run, delayMs) => required.host.schedule({ run, delayMs }), exportUnavailableWarning: required.config.exportUnavailableWarning,
  }) };
  const reads = createConsentReadBindings(context);
  return { ...reads, applySiteCookieConsent: (
    input: { registration: SiteConsentRegistrationPorts<Request, Response>; deps: Deps; consent: NonNullable<Deps['cookieConsent']> },
    optional: { client?: import('./runtime-ports.js').ConsentClientAsset } = {},
  ) => mountConsentRuntime({ context, reads, ...input }, optional) };
}
