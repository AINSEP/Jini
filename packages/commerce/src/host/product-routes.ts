import type { IRouter, Request, Response } from "express";

import { productCheckoutWhenReady } from "@jini-ai/cms/public-http/routes/site/product-checkout";
import { serveStorefrontProduct, serveStorefrontProducts } from "@jini-ai/cms/public-http/routes/site/products";

import type { CommerceCatalogReader, CommerceRuntime } from "./types.js";
import type { CommerceStorefrontWeb } from "./web.js";

export interface ProductContext<TTheme extends object, TVisitor> {
  web: Pick<CommerceStorefrontWeb<TTheme, TVisitor>, "client" | "productPages">;
  workspaceId: string;
  runtime: Pick<CommerceRuntime, "status" | "checkoutOrigin">;
  catalog: CommerceCatalogReader;
}

/** The gate has already answered readiness for this request; the pages reuse it. */
function productPage<TTheme extends object, TVisitor>(
  { web }: ProductContext<TTheme, TVisitor>, req: Request, res: Response,
) {
  const { faultHtml, ...ports } = web.productPages(req, res);
  return {
    ports: { ...ports, readiness: () => res.locals?.commerceStatus },
    fault: (message: string) => (required: { errorId: string }) => faultHtml(required, { message }),
  };
}

function serveDetail<TTheme extends object, TVisitor>(context: ProductContext<TTheme, TVisitor>, req: Request, res: Response): Promise<void> {
  const { web, workspaceId, runtime, catalog } = context;
  const { ports, fault } = productPage(context, req, res);
  return serveStorefrontProduct<TTheme, TVisitor>({
    ...ports,
    id: String(req.params.id ?? ""),
    find: catalog.findProduct,
    decorateCheckout: ({ html, product }) => productCheckoutWhenReady({
      html, workspaceId, priceId: product.priceId, productSlug: product.slug || product.id,
      currentOrigin: `${web.client(req).protocol}://${req.get("host")}`, commerce: runtime,
    }, { readiness: res.locals?.commerceStatus }),
    missing: () => { res.status(404).type("html").send("<h1>404: product not found</h1><p><a href='/products'>All products</a></p>"); },
    operation: "products:detail",
    faultHtml: fault("This product could not be loaded."),
  });
}

export function registerProductRoutes<TTheme extends object, TVisitor>(
  { router, context }: { router: IRouter; context: ProductContext<TTheme, TVisitor> },
): void {
  router.get("/products", (req, res, next) => {
    const { ports, fault } = productPage(context, req, res);
    serveStorefrontProducts<TTheme, TVisitor>({
      ...ports, list: context.catalog.listProducts,
      operation: "products:catalog", faultHtml: fault("The product catalog could not be loaded."),
    }).catch(next);
  });
  router.get("/products/:id", (req, res, next) => { serveDetail(context, req, res).catch(next); });
}
