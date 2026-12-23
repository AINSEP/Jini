import type { Request, Response } from "express";

import type { serveStorefrontProducts } from "@jini-ai/cms/public-http/routes/site/products";
import type { RateLimiter } from "@jini-ai/core/contracts/server";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";

type ProductPage<TTheme extends object, TVisitor> = Parameters<typeof serveStorefrontProducts<TTheme, TVisitor>>[0];

/** The host's own page sender and theme for the product grid and detail pages. */
export type CommerceProductPages<TTheme extends object, TVisitor> =
  Pick<ProductPage<TTheme, TVisitor>, "context" | "renderSite" | "perVisitor" | "send" | "reportFault" | "sendFault"> & {
    faultHtml(required: { errorId: string }, optional: { message: string }): string;
  };

/** Failure recording bound to one response, so a host can tie an incident to its request. */
export interface CommerceFailures {
  reporter: Pick<ErrorReporter, "record">;
  report(required: { error: unknown; operation: string }): { errorId: string };
}

/**
 * What the buyer and product routes take from the host's web server. The host mounts its webhook
 * route before its JSON body parser and the storefront after it, ahead of any catch-all page route.
 */
export interface CommerceStorefrontWeb<TTheme extends object = object, TVisitor = unknown> {
  /** The signed-in member's id, or null for a visitor. */
  member(req: Request): Promise<string | null>;
  /** Facts only the host can trust behind its proxy. */
  client(req: Request): { ip: string; protocol: string; sameOrigin: boolean };
  rateLimiter: Pick<RateLimiter, "check">;
  /** `body` is already escaped HTML; `title` is plain text. A renderer that throws gets the plain page. */
  renderBuyerPage?: (required: { req: Request; res: Response; title: string; body: string }) => string | Promise<string>;
  productPages(req: Request, res: Response): CommerceProductPages<TTheme, TVisitor>;
  failures?: (res: Response) => CommerceFailures;
}
