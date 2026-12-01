import { resolvePageRouteTheme } from "./pages/page-route-context.js";
import type { SiteProduct } from '../../http/site/render-context.js';
import type { ProductCheckoutReadiness } from './product-checkout.js';

/** Shared by live routes and static export: one bounded projection, no per-product price reads.
 * An absent commerce plugin exposes no products. @complexity O(24) response rows, <=2 DB reads. */
export async function resolveStorefrontProducts({ list }: {
  list: ((required: Record<string, never>, optional?: { readiness?: ProductCheckoutReadiness | undefined }) => Promise<SiteProduct[]>) | undefined;
}, optional: { readiness?: ProductCheckoutReadiness | undefined } = {}): Promise<SiteProduct[]> {
  return (await list?.({}, optional)) ?? [];
}

/** Missing adapters expose no product, while registered adapters keep the scoped point lookup. */
export async function resolveStorefrontProduct({ id, find }: {
  id: string; find: ((required: { idOrSlug: string }, optional?: { readiness?: ProductCheckoutReadiness | undefined }) => Promise<SiteProduct | null>) | undefined;
}, optional: { readiness?: ProductCheckoutReadiness | undefined } = {}): Promise<SiteProduct | null> {
  return await find?.({ idOrSlug: id }, optional) ?? null;
}

async function resolveStorefrontPage<TTheme extends object>(required: {
  resolveRenderThemeId: () => Promise<string>;
  resolveSiteAssistantWidgetForRequest: () => Promise<boolean | 'react' | 'vanilla'>;
  title: () => Promise<string>; resolveActiveTheme: (required: { activeThemeId: string }) => TTheme | string | null;
  noThemeId: string; missingTheme: () => void;
}, _optional = {}) {
  const [activeThemeId, siteAssistantEnabled, siteTitle] = await Promise.all([
    required.resolveRenderThemeId(), required.resolveSiteAssistantWidgetForRequest(), required.title(),
  ]);
  const resolved = resolvePageRouteTheme({ resolved: required.resolveActiveTheme({ activeThemeId }), noThemeId: required.noThemeId });
  if (resolved.kind === 'missing') { required.missingTheme(); return null; }
  return { theme: resolved.theme, siteAssistantEnabled, siteTitle };
}

export async function serveStorefrontProducts<TTheme extends object, TVisitor>(required: {
  list: Parameters<typeof resolveStorefrontProducts>[0]['list']; readiness: () => ProductCheckoutReadiness | undefined;
  context: Parameters<typeof resolveStorefrontPage<TTheme>>[0];
  renderSite: (required: { theme: TTheme | null; route: 'products' | 'product'; siteTitle: string; posts: []; products: SiteProduct[]; product?: SiteProduct; siteAssistantEnabled: boolean | 'react' | 'vanilla' }) => Promise<string>;
  perVisitor: () => TVisitor; send: (required: { html: string; perVisitor: TVisitor }) => Promise<void>;
  operation: string; reportFault: (required: { error: unknown; operation: string }) => { errorId: string };
  faultHtml: (required: { errorId: string }) => string; sendFault: (html: string) => void;
}, _optional = {}): Promise<void> {
  try {
    const products = await resolveStorefrontProducts({ list: required.list }, { readiness: required.readiness() });
    const page = await resolveStorefrontPage(required.context);
    if (page === null) return;
    const html = await required.renderSite({ ...page, route: 'products', posts: [], products });
    await required.send({ html, perVisitor: required.perVisitor() });
  } catch (error) {
    const { errorId } = required.reportFault({ error, operation: required.operation });
    required.sendFault(required.faultHtml({ errorId }));
  }
}

export async function serveStorefrontProduct<TTheme extends object, TVisitor>(required: Omit<Parameters<typeof serveStorefrontProducts<TTheme, TVisitor>>[0], 'list'> & {
  id: string; find: Parameters<typeof resolveStorefrontProduct>[0]['find'];
  decorateCheckout: (required: { html: string; product: SiteProduct }) => Promise<string>; missing: () => void;
}, _optional = {}): Promise<void> {
  try {
    // The point lookup reaches products beyond the bounded catalog grid; id wins over slug.
    const product = await resolveStorefrontProduct({ id: String(required.id ?? ''), find: required.find }, { readiness: required.readiness() });
    if (!product) { required.missing(); return; }
    const page = await resolveStorefrontPage(required.context);
    if (page === null) return;
    const rendered = await required.renderSite({ ...page, route: 'product', posts: [], products: [product], product });
    const html = await required.decorateCheckout({ html: rendered, product });
    await required.send({ html, perVisitor: required.perVisitor() });
  } catch (error) {
    const { errorId } = required.reportFault({ error, operation: required.operation });
    required.sendFault(required.faultHtml({ errorId }));
  }
}
