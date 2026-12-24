/** @file The storefront page functions a host binds from `@jini-ai/cms/public-http/routes/site`, as this package calls them. */

import type { StorefrontSiteProduct } from "../catalog/index.js";

type SiteAssistant = boolean | "react" | "vanilla";
/** A product as page code sees it; other product sources may know no currency. */
type PageProduct = Omit<StorefrontSiteProduct, "currency"> & Partial<Pick<StorefrontSiteProduct, "currency">>;
interface Readiness { active: boolean; ready: boolean; checkoutOrigin?: string | null }
interface ReadinessOption { readiness?: Readiness | undefined }

export interface CommerceProductsRequest<TTheme extends object, TVisitor> {
  list: (required: Record<string, never>, optional?: ReadinessOption) => Promise<StorefrontSiteProduct[]>;
  readiness: () => Readiness | undefined;
  context: {
    resolveRenderThemeId: () => Promise<string>;
    resolveSiteAssistantWidgetForRequest: () => Promise<SiteAssistant>;
    title: () => Promise<string>;
    resolveActiveTheme: (required: { activeThemeId: string }) => TTheme | string | null;
    noThemeId: string;
    missingTheme: () => void;
  };
  renderSite: (required: {
    theme: TTheme | null; route: "products" | "product"; siteTitle: string; posts: [];
    products: PageProduct[]; product?: PageProduct; siteAssistantEnabled: SiteAssistant;
  }) => Promise<string>;
  perVisitor: () => TVisitor;
  send: (required: { html: string; perVisitor: TVisitor }) => Promise<void>;
  operation: string;
  reportFault: (required: { error: unknown; operation: string }) => { errorId: string };
  faultHtml: (required: { errorId: string }) => string;
  sendFault: (html: string) => void;
}

export interface CommerceProductRequest<TTheme extends object, TVisitor> extends Omit<CommerceProductsRequest<TTheme, TVisitor>, "list"> {
  id: string;
  find: (required: { idOrSlug: string }, optional?: ReadinessOption) => Promise<StorefrontSiteProduct | null>;
  decorateCheckout: (required: { html: string; product: PageProduct }) => Promise<string>;
  missing: () => void;
}

export interface CommerceProductServing {
  serveStorefrontProducts: <TTheme extends object, TVisitor>(required: CommerceProductsRequest<TTheme, TVisitor>) => Promise<void>;
  serveStorefrontProduct: <TTheme extends object, TVisitor>(required: CommerceProductRequest<TTheme, TVisitor>) => Promise<void>;
  productCheckoutWhenReady: (
    required: {
      html: string; workspaceId: string; priceId: string | undefined; productSlug: string; currentOrigin: string;
      commerce: { status(): Promise<Readiness>; checkoutOrigin(): Promise<string | null> };
    },
    optional: { readiness?: Readiness },
  ) => Promise<string>;
}
