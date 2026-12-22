import express, { type IRouter, type RequestHandler, type Response } from "express";

import { escapeHtml } from "@jini-ai/core/text";

import { COMMERCE_CHECKOUT_SCRIPT } from "../browser/checkout.js";
import { commerceFailures, type FailurePorts } from "./failures.js";
import { registerProductRoutes } from "./product-routes.js";
import { registerPurchaseRoutes } from "./purchase-routes.js";
import type { CommerceCatalogReader, CommerceModuleOptional, CommerceRuntime, CommerceStorefrontStatus } from "./types.js";
import type { CommerceFailures, CommerceStorefrontWeb } from "./web.js";

const BUYER_PATHS: ReadonlySet<string> = new Set(["/commerce/return", "/commerce/cancel", "/commerce/checkout.js"]);

const isProductPath = (path: string): boolean => path === "/products" || path.startsWith("/products/");

interface GateContext {
  storefront: RequestHandler;
  runtime: Pick<CommerceRuntime, "storefrontStatus">;
  failures: (res: Response) => CommerceFailures;
}

function unavailable({ res, errorId }: { res: Response; errorId: string }): void {
  res.status(503).type("html").send(`<h1>The shop catalog is temporarily unavailable.</h1><p>Please try again shortly.</p><p>Reference: ${escapeHtml({ text: errorId })}</p>`);
}

/** Null means the store is off, so the path belongs to the rest of the site. */
async function admit(
  { runtime, productPath, res }: { runtime: GateContext["runtime"]; productPath: boolean; res: Response },
): Promise<"skip" | "answered" | CommerceStorefrontStatus> {
  const status = await runtime.storefrontStatus();
  if (!status.active) return "skip";
  if (productPath && !status.ready) {
    res.status(404).type("html").send("<h1>This shop is not accepting purchases.</h1>");
    return "answered";
  }
  return status;
}

/**
 * The order API answers for itself. The shop's pages exist only while the store is on, and buyer
 * pages stay up while checkout is paused because a payment may still be settling.
 */
function storefrontGate({ storefront, runtime, failures }: GateContext): RequestHandler {
  return async (req, res, next) => {
    const path = req.path.toLowerCase();
    if (path.startsWith("/api/commerce/v1/")) { storefront(req, res, next); return; }
    const productPath = isProductPath(path);
    if (!productPath && !BUYER_PATHS.has(path.replace(/\/$/, ""))) { next(); return; }
    try {
      const status = await admit({ runtime, productPath, res });
      if (status === "answered") return;
      if (status === "skip") { next(); return; }
      res.locals.commerceStatus = status;
      storefront(req, res, next);
    } catch (error) {
      unavailable({ res, ...failures(res).report({ error, operation: "commerce:storefront" }) });
    }
  };
}

/** Mounts the shop's pages and order API on the host's own app, as one gated router. */
export function registerCommerceStorefront<TTheme extends object, TVisitor>(
  { router, web, workspaceId, runtime, catalog, ports }: {
    router: IRouter; web: CommerceStorefrontWeb<TTheme, TVisitor>; workspaceId: string;
    runtime: CommerceRuntime; catalog: CommerceCatalogReader; ports: FailurePorts;
  },
  optional: Pick<CommerceModuleOptional, "reporter" | "redaction"> = {},
): void {
  const failures = commerceFailures({ web, ports }, optional);
  const storefront = express.Router();
  registerPurchaseRoutes({ router: storefront, context: { web, workspaceId, runtime, failures } });
  storefront.get("/commerce/checkout.js", (_req, res) => {
    res.set("Cache-Control", "public, max-age=300").type("text/javascript").send(COMMERCE_CHECKOUT_SCRIPT);
  });
  registerProductRoutes({ router: storefront, context: { web, workspaceId, runtime, catalog } });
  router.use(storefrontGate({ storefront, runtime, failures }));
}
