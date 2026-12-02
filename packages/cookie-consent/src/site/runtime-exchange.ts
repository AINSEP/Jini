import type { ConsentDocumentDeps } from './runtime-ports.js';
import type { ConsentRuntimeMount } from './runtime-mount.js';

/** Each public failure uses the host's reporter once, then returns only visitor copy and its reference. */
export function consentFailure<App, Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps>(required: {
  mount: ConsentRuntimeMount<App, Deps, Request, Response, DocDeps>; response: Response; operation: 'consent:public-context' | 'consent:static-loader' | 'consent:save';
}, _optional = {}) {
  const { mount: { context: { host } }, response, operation } = required;
  return {
    report: (error: unknown) => host.reportFailure({ response, error, operation }),
    diagnosticFailure: () => host.diagnosticFailure({ operation }),
    write: (errorId: string | undefined) => {
      const reply = host.reply({ response });
      reply.status({ code: 503 });
      if (operation === 'consent:static-loader') {
        reply.type({ contentType: 'text/javascript' }); reply.set({ name: 'Cache-Control', value: 'no-store' });
        reply.send({ body: `/* Cookie preferences could not be loaded. Wait a minute, then reload to try again.${errorId ? ` Reference: ${errorId}` : ''} */` });
        return;
      }
      if (operation === 'consent:save') reply.set({ name: 'Cache-Control', value: 'no-store' });
      reply.json({ body: { error: operation === 'consent:save' ? 'Your choice could not be saved. Try again.' : 'Cookie preferences could not be loaded. Wait a minute, then reload to try again.', ...(errorId ? { errorId } : {}) } });
    },
  };
}

/** Public context shares the site's publication retry window and keeps visitor state out of HTML caches. */
export function mountConsentContext<App, Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps>(
  mount: ConsentRuntimeMount<App, Deps, Request, Response, DocDeps>, _optional = {},
): void {
  const { app, consent, context: { host, config, http, owner } } = mount;
  host.mountGet({ app, path: `${config.endpoint}/context`, handle: ({ request, response }) => {
    const facts = host.request({ request }); const reply = host.reply({ response });
    return http.context({ readPolicy: () => owner.documentPolicy({ consent }), resolvers: () => consent.regionResolvers(),
      request: { header: name => facts.header({ name }) ?? null, get ip() { return facts.ip; } },
      setRegionCookie: hint => http.setRegionCookie({ hint, get cookieHeader() { return facts.header({ name: 'cookie' }); },
        get secure() { return facts.secure; }, get origin() { return facts.origin; },
        cookie: (name, value, options) => reply.cookie({ name, value, options }), clearCookie: (name, options) => reply.clearCookie({ name, options }),
      }),
      clearLegacyCookie: () => http.clearLegacyCookie({ cookieHeader: facts.header({ name: 'cookie' }), clearCookie: (name, options) => reply.clearCookie({ name, options }) }),
      setCache: value => reply.set({ name: 'Cache-Control', value }), json: body => reply.json({ body }), unavailable: () => new Error('Cookie preferences are not available.'),
      failure: consentFailure({ mount, response, operation: 'consent:public-context' }),
    });
  } });
}

/** Authored static documents load the same construction assets as managed shells. No page bytes
 * are inspected or changed; the browser installs only this server-owned contribution. */
export function mountConsentLoader<App, Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps>(
  mount: ConsentRuntimeMount<App, Deps, Request, Response, DocDeps>, _optional = {},
): void {
  const { app, deps, reads, context: { host, config, http } } = mount;
  host.mountGet({ app, path: config.loaderSrc, handle: ({ request, response }) => http.staticThemeLoader({
    get readThemeId() { return host.theme({ deps }).readThemeId; }, resolveTheme: input => host.theme({ deps }).resolveTheme(input),
    get noThemeId() { return host.theme({ deps }).noThemeId; }, assets: scripts => reads.siteConsentDocumentAssets({ deps, request, scripts }), exporting: () => host.request({ request }).exporting,
    write: body => {
      const reply = host.reply({ response }); reply.type({ contentType: 'text/javascript' });
      reply.set({ name: 'Cache-Control', value: 'public, max-age=60' }); reply.set({ name: 'Vary', value: config.staticExportHeader }); reply.send({ body });
    },
    failure: consentFailure({ mount, response, operation: 'consent:static-loader' }),
  }) });
}

/** The same server-owned script policy gates diagnostics and all other document contributions. */
export function mountConsentDiagnostics<App, Deps extends DocDeps, Request, Response, DocDeps extends ConsentDocumentDeps>(
  { app, deps, context: { host, config, http } }: ConsentRuntimeMount<App, Deps, Request, Response, DocDeps>, _optional = {},
): void {
  host.mountGet({ app, path: config.diagnosticsPath, handle: ({ response }) => {
    const reply = host.reply({ response });
    return http.diagnostics({ enabled: () => host.diagnosticsEnabled({ deps }), setCache: value => reply.set({ name: 'Cache-Control', value }),
      missing: () => { reply.status({ code: 404 }); reply.end({}); },
      send: () => { reply.type({ contentType: 'text/javascript' }); reply.send({ body: host.diagnosticsModule({}) }); },
    });
  } });
}
