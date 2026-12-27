import type { AddressInfo } from "node:net";

import express from "express";
import { afterEach, describe, expect, test, vi } from "vitest";

import { productCheckoutWhenReady } from "@jini-ai/cms/public-http/routes/site/product-checkout";
import { serveStorefrontProduct, serveStorefrontProducts } from "@jini-ai/cms/public-http/routes/site/products";
import { mountJsonRoute } from "@jini-ai/http-kit";
import { registerCommerceStorefront } from "../storefront.js";
import type { CommerceCatalogReader, CommerceRuntime, CommerceStorefrontStatus } from "../types.js";
import type { CommerceStorefrontWeb } from "../web.js";

const READY: CommerceStorefrontStatus = { active: true, ready: true, reason: null, checkoutOrigin: "https://shop.example" };
const PAUSED: CommerceStorefrontStatus = { active: true, ready: false, reason: "Paused for a reason." };
const OFF: CommerceStorefrontStatus = { active: false, ready: false, reason: null };

const servers: Array<{ close(): void }> = [];
afterEach(() => { for (const server of servers.splice(0)) server.close(); });

async function mount(
  { status = async () => READY, web = {}, catalog = { listProducts: async () => [], findProduct: async () => null } }: {
    status?: () => Promise<CommerceStorefrontStatus>;
    web?: Partial<CommerceStorefrontWeb>;
    catalog?: CommerceCatalogReader;
  } = {},
) {
  let statusReads = 0;
  const warnings: string[] = [];
  const causes: unknown[] = [];
  const refuse = async () => { throw Object.assign(new Error("closed"), { code: "COMMERCE_UNAVAILABLE" }); };
  const checkout = {
    checkoutOrigin: async () => "https://shop.example", activate: async () => ({ ready: false, reason: "Paused for a reason." }),
    createOrder: refuse, pay: refuse, readOrder: refuse,
  };
  const runtime = {
    ...checkout, forRequest: () => checkout,
    storefrontStatus: async () => { statusReads += 1; return status(); },
  } as unknown as CommerceRuntime;
  const app = express();
  app.use(express.json());
  registerCommerceStorefront({
    router: app, workspaceId: "ws", runtime, catalog,
    ports: { newId: () => "ref-1", logger: {
      info: () => {}, error: () => {},
      warn: ({ message }, { error } = {}) => { warnings.push(message); causes.push(error); },
    } },
    web: {
      mountJsonRoute,
      productServing: { serveStorefrontProducts, serveStorefrontProduct, productCheckoutWhenReady },
      member: async () => "member",
      client: () => ({ ip: "192.0.2.1", protocol: "https", sameOrigin: true }),
      rateLimiter: { check: async () => ({ allowed: true }) as never },
      productPages: () => ({}) as never,
      ...web,
    },
  });
  app.use((_req, res) => { res.status(418).send("host page"); });
  const server = app.listen(0);
  servers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const get = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    return { status: response.status, body: await response.text() };
  };
  const cacheControl = async (path: string) => (await fetch(`http://127.0.0.1:${port}${path}`)).headers.get("cache-control");
  return { get, cacheControl, warnings, causes, statusReads: () => statusReads };
}

describe("commerce storefront gate", () => {
  test("a store that is off leaves the shop paths to the host", async () => {
    const { get } = await mount({ status: async () => OFF });
    for (const path of ["/products", "/products/mug", "/commerce/return", "/commerce/checkout.js"]) {
      expect(await get(path)).toEqual({ status: 418, body: "host page" });
    }
  });

  test("paths match in any case with one trailing slash, and nothing else is gated", async () => {
    const { get, statusReads } = await mount();
    expect((await get("/Commerce/Checkout.js/")).status).toBe(200);
    expect(statusReads()).toBe(1);
    expect((await get("/commerce/checkout.js//")).status).toBe(418);
    expect((await get("/about")).status).toBe(418);
    expect(statusReads()).toBe(1);
  });

  test("the order API answers without a status check", async () => {
    const { get, statusReads } = await mount({ status: async () => OFF });
    const reply = await get("/api/commerce/v1/workspaces/other/orders/o1");
    expect(reply.status).toBe(404);
    expect(JSON.parse(reply.body)).toMatchObject({ code: "SHOP_NOT_FOUND" });
    expect(statusReads()).toBe(0);
  });

  test("a paused store hides products and keeps buyer pages and the script", async () => {
    const { get } = await mount({ status: async () => PAUSED });
    for (const path of ["/products", "/PRODUCTS/mug"]) {
      expect(await get(path)).toEqual({ status: 404, body: "<h1>This shop is not accepting purchases.</h1>" });
    }
    expect((await get("/commerce/checkout.js")).status).toBe(200);
    expect((await get("/commerce/cancel")).status).toBe(400);
  });

  test("an unreadable status answers 503 with a reference and logs the cause", async () => {
    const { get, warnings, causes } = await mount({ status: async () => { throw new Error("database is gone"); } });
    const reply = await get("/products");
    expect(reply.status).toBe(503);
    expect(reply.body).toContain("Reference: ref-1");
    expect(warnings).toEqual(["commerce:storefront failed (error ref-1)."]);
    expect(causes).toEqual([expect.objectContaining({ message: "database is gone" })]);
  });
});

describe("commerce buyer pages", () => {
  test("are never cached, while the checkout script is for five minutes", async () => {
    const { cacheControl } = await mount();
    expect(await cacheControl("/commerce/return")).toBe("no-store");
    expect(await cacheControl("/commerce/checkout.js")).toBe("public, max-age=300");
  });

  test("render a plain page with no theme", async () => {
    const { get } = await mount();
    const reply = await get("/commerce/return");
    expect(reply.status).toBe(400);
    expect(reply.body).toContain("<title>Check your order</title>");
    expect(reply.body).toContain("Open your saved order link to check its payment status.");
  });

  test("fall back to the plain page when the host renderer throws", async () => {
    const { get, warnings, causes } = await mount({ web: { renderBuyerPage: () => { throw new Error("theme is broken"); } } });
    const reply = await get("/commerce/return");
    expect(reply.status).toBe(400);
    expect(reply.body).toContain("Open your saved order link to check its payment status.");
    expect(warnings).toEqual(["commerce:buyer-page failed (error ref-1)."]);
    expect(causes).toEqual([expect.objectContaining({ message: "theme is broken" })]);
  });
});

describe("commerce product pages", () => {
  const productPages: CommerceStorefrontWeb["productPages"] = (_req, res) => ({
    context: {
      resolveRenderThemeId: async () => "theme", resolveSiteAssistantWidgetForRequest: async () => false,
      title: async () => "Shop", resolveActiveTheme: () => ({}), noThemeId: "none", missingTheme: () => {},
    },
    renderSite: async ({ route }) => `<main>${route}</main>`,
    perVisitor: () => undefined,
    send: async ({ html }) => { res.send(html); },
    reportFault: () => ({ errorId: "ref-2" }),
    sendFault: (html) => { res.status(500).send(html); },
    faultHtml: ({ errorId }, { message }) => `${message} ${errorId}`,
  });

  test("reuses the gate's readiness for the product lookup and checkout decoration", async () => {
    const findProduct = vi.fn<CommerceCatalogReader["findProduct"]>(async () => ({
      id: "p1", slug: "mug", title: "Mug", priceId: "price-1", price: 1200, currency: "USD",
    }));
    const decorate = vi.fn<typeof productCheckoutWhenReady>(async ({ html }) => html + "<button>Buy</button>");
    const { get, statusReads } = await mount({
      catalog: { listProducts: async () => [], findProduct },
      web: { productPages, productServing: { serveStorefrontProducts, serveStorefrontProduct, productCheckoutWhenReady: decorate } },
    });

    expect(await get("/products/mug")).toEqual({ status: 200, body: "<main>product</main><button>Buy</button>" });
    expect(statusReads()).toBe(1);
    expect(findProduct).toHaveBeenCalledExactlyOnceWith({ idOrSlug: "mug" }, { readiness: READY });
    expect(decorate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ priceId: "price-1", productSlug: "mug" }), { readiness: READY },
    );
  });

  test("render through the host's page ports and answer a missing product", async () => {
    const { get } = await mount({ web: { productPages } });
    expect(await get("/products")).toEqual({ status: 200, body: "<main>products</main>" });
    const missing = await get("/products/nothing");
    expect(missing.status).toBe(404);
    expect(missing.body).toContain("404: product not found");
  });
});
