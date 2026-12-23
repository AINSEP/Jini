import type { Request, Response } from "express";

import { escapeHtml } from "@jini-ai/core/text";

import type { CommerceFailures, CommerceStorefrontWeb } from "./web.js";

export interface BuyerPage { status: number; title: string; message: string; order?: { id: string; status: string } }

function buyerPageBody({ title, message, order }: BuyerPage): string {
  const orderMarkup = order ? `<p>Order <span>${escapeHtml({ text: order.id })}</span></p>` : "";
  const state = order ? ` data-order-status="${escapeHtml({ text: order.status })}"` : "";
  return `<section class="wrap commerce-order"${state}><h1>${escapeHtml({ text: title })}</h1><p role="status">${escapeHtml({ text: message })}</p>${orderMarkup}<p><a class="button" href="/products">Back to shop</a></p></section>`;
}

const plainPage = ({ title, body }: { title: string; body: string }): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml({ text: title })}</title></head><body><main>${body}</main></body></html>`;

/** The buyer may already have paid, so a failing theme still shows them their order. */
export function buyerPageRenderer(
  { web, failures, req, res }: { web: Pick<CommerceStorefrontWeb, "renderBuyerPage">; failures: CommerceFailures; req: Request; res: Response },
): (page: BuyerPage) => Promise<string> {
  return async (page) => {
    const content = { title: page.title, body: buyerPageBody(page) };
    if (!web.renderBuyerPage) return plainPage(content);
    try {
      return await web.renderBuyerPage({ req, res, ...content });
    } catch (error) {
      failures.report({ error, operation: "commerce:buyer-page" });
      return plainPage(content);
    }
  };
}
