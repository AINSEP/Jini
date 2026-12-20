import { buildDomainRegistrations, indexCatalogById, type AgentToolDefinition, type AgentToolSideEffect, type ToolRegistration } from "@jini-ai/core";
import { nowIso, type Clock, type IdGenerator } from "@jini-ai/core/primitives";
import { adaptLegacyAuthorize, requireToolPermission, type LegacyToolAuthorizeFn as AuthorizeFn } from "@jini-ai/core";
import { CommerceProductNotFoundError } from "./catalog/errors.js";
import { CommerceUnavailableError, type CommerceServer } from "./catalog/plugin-server.js";
import type { CommercePriceRepoPort, CommerceProductRepoPort } from "./catalog/ports.js";
import { readAmount, requiredText, strictInput } from "./core/tool-input.js";
import { ToolInputError } from "@jini-ai/core";

export interface CommerceCatalogToolsDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  commerce: Pick<CommerceServer, "activate">;
  products: CommerceProductRepoPort;
  prices: CommercePriceRepoPort;
  clock: Clock;
  idGen: IdGenerator;
}
const permission = "admin.integrations.manage";
const STOREFRONT_LIMIT_WARNING = "The storefront grid shows at most 24 priced products. This catalog has more than 24 active products; use each product’s direct /products/<slug> link for products beyond the grid.";
export const commerceCatalogToolCatalog: AgentToolDefinition[] = [{
  name: "commerce_create_product",
  purpose: "Create an active one-time product in the store catalog.",
  metadata: {
    search: {
      keywords: "create product add item store catalog shop merchandise",
      queries: [
        "Add a new product to my store.",
        "Create an item I can sell on the site.",
      ],
    },
  },
  description: `Create an active one-time product in the workspace commerce catalog.
Use when: Adding a new product to sell in the store before setting its price.
Don't use when: Setting or updating a product's price — use commerce_create_price instead; checking store setup or payment provider readiness — use commerce_get_status instead.
Arguments: name (1–200 non-blank characters) is the product display name; slug (1–100 characters, lowercase letters/digits separated by single hyphens) is the unique URL segment for /products/<slug>.
Returns: { product: { id, workspaceId, name, slug, kind, status, createdAt, updatedAt, version }, warnings? }. Pass product.id to commerce_create_price to attach a price; warnings appears when active products exceed the 24-item storefront grid limit or the grid check fails.
Side effects: Activates commerce if needed and saves a new active one_time product record. Does not create a price, move money, or alter existing orders.
Fails when: Caller lacks admin.integrations.manage authorization (ForbiddenError), commerce is unavailable or bound to another workspace (COMMERCE_UNAVAILABLE / CommerceUnavailableError), input has unknown, blank, or invalid fields or a malformed slug (ToolInputError), the slug already exists in this workspace (CommerceProductSlugConflictError), or the call is aborted.`,
  sideEffects: "mutates-durable-state", authorization: { permission },
  inputExample: { name: "Example notebook", slug: "example-notebook" },
  usageNotes: "Replace the example name and slug with the intended product name and a unique lowercase, hyphen-separated slug.",
  inputSchema: { type: "object", additionalProperties: false, required: ["name", "slug"], properties: {
    name: { type: "string", minLength: 1, maxLength: 200 }, slug: { type: "string", minLength: 1, maxLength: 100, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" },
  } },
}, {
  name: "commerce_create_price",
  purpose: "Create a one-time price for an active product and archive older prices.",
  metadata: {
    search: {
      keywords: "create price set cost amount currency store product pricing",
      queries: [
        "Set the price for a product in my store.",
        "Change how much an item costs.",
      ],
    },
  },
  description: `Create a one-time active price for an existing active product in the workspace commerce catalog.
Use when: Setting the initial price on a newly created product or replacing an active product's current price before offering checkout.
Don't use when: Creating the product itself — use commerce_create_product instead; checking store readiness or available payment providers — use commerce_get_status instead.
Arguments: productId (1–200 non-blank characters) is the product.id returned by commerce_create_product; amount takes minorUnits (positive integer up to Number.MAX_SAFE_INTEGER, e.g. 1200 for $12.00; JPY has no decimal units) and currency (3-letter uppercase ISO code such as USD).
Returns: { price: { id, workspaceId, productId, unitAmount: { minorUnits, currency }, status, createdAt, version }, warnings? }. warnings appears when active products exceed the 24-item storefront grid limit or the grid check fails.
Side effects: Activates commerce if needed, saves a new active price record for productId, and archives older active prices for that product. Does not move money or alter prices on existing orders.
Fails when: Caller lacks admin.integrations.manage authorization (ForbiddenError), commerce is unavailable or bound to another workspace (COMMERCE_UNAVAILABLE / CommerceUnavailableError), input has unknown, blank, or invalid fields or an invalid amount (ToolInputError), productId does not match an active product in this workspace (CommerceProductNotFoundError), or the call is aborted.`,
  sideEffects: "mutates-durable-state", authorization: { permission },
  inputExample: { productId: "example-product-id", amount: { minorUnits: 1200, currency: "USD" } },
  usageNotes: "Use the real product ID returned by commerce_create_product or the catalog. Replace the amount and currency with the intended price in whole minor units.",
  inputSchema: { type: "object", additionalProperties: false, required: ["productId", "amount"], properties: {
    productId: { type: "string", minLength: 1, maxLength: 200 }, amount: { type: "object", additionalProperties: false, required: ["minorUnits", "currency"], properties: {
      minorUnits: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, currency: { type: "string", pattern: "^[A-Z]{3}$" },
    } },
  } },
}];
export const commerceCatalogDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map([
  ["commerce_create_product", "mutates-durable-state"], ["commerce_create_price", "mutates-durable-state"],
]);

/** Authorization precedes activation/migration; disabled commerce cannot create new catalog rows. */
async function requireSetup({ deps, principalId }: { deps: CommerceCatalogToolsDeps; principalId: string }): Promise<void> {
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId, permission }, { entityType: "integration" });
  const status = await deps.commerce.activate();
  if (status.scope.workspaceId !== deps.workspaceId) throw new CommerceUnavailableError("Commerce is configured for another workspace.");
  if (!status.ready) throw new CommerceUnavailableError(status.reason ?? "Commerce catalog is temporarily unavailable.");
}

/** Bounded setup-time warning: no per-product price queries or pagination is introduced. */
async function storefrontWarnings({ products, workspaceId }: Pick<CommerceCatalogToolsDeps, 'products' | 'workspaceId'>): Promise<{ warnings?: string[] }> {
  try {
    const active = await products.listActive({ workspaceId, limit: 25 });
    return active.length > 24 ? { warnings: [STOREFRONT_LIMIT_WARNING] } : {};
  } catch {
    return { warnings: ['The catalog record was saved. The storefront size could not be checked; the grid shows at most 24 priced products, and direct product links remain available.'] };
  }
}

/**
 * Setup tools create new records; prices are never updated underneath purchase-time snapshots.
 * @complexity O(1): scoped record work plus one bounded read of at most 25 active products.
 */
export function buildCommerceCatalogRegistrations(deps: CommerceCatalogToolsDeps, _optional: Record<string, never> = {}): ToolRegistration[] {
  return buildDomainRegistrations({ domain: "commerce-catalog", catalogModule: "commerce/catalog-tools.ts",
    catalog: indexCatalogById({ catalog: commerceCatalogToolCatalog }), derivedRisk: commerceCatalogDerivedRisk,
    handlers: {
      commerce_create_product: async ctx => {
        await requireSetup({ deps, principalId: ctx.principal.id });
        const input = strictInput({ input: ctx.input, allowed: ["name", "slug"] });
        const name = requiredText({ input, key: "name" }, { max: 200 });
        const slug = requiredText({ input, key: "slug" }, { max: 100 });
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new ToolInputError({ message: "slug must contain lowercase words separated by single hyphens" });
        const at = nowIso({ clock: deps.clock });
        const product = { id: deps.idGen.newId(), workspaceId: deps.workspaceId, name, slug, kind: "one_time" as const, status: "active" as const, createdAt: at, updatedAt: at, version: 1 };
        ctx.signal.throwIfAborted();
        await deps.products.save(product);
        return { product, ...await storefrontWarnings(deps) };
      },
      commerce_create_price: async ctx => {
        await requireSetup({ deps, principalId: ctx.principal.id });
        const input = strictInput({ input: ctx.input, allowed: ["productId", "amount"] });
        const productId = requiredText({ input, key: "productId" }, { max: 200 });
        const unitAmount = readAmount({ input });
        const product = await deps.products.findById({ workspaceId: deps.workspaceId, id: productId });
        if (!product || product.workspaceId !== deps.workspaceId || product.status !== "active") throw new CommerceProductNotFoundError("Active product was not found in this workspace.");
        const price = { id: deps.idGen.newId(), workspaceId: deps.workspaceId, productId, unitAmount, status: "active" as const, createdAt: nowIso({ clock: deps.clock }), version: 1 };
        ctx.signal.throwIfAborted();
        await deps.prices.save(price);
        return { price, ...await storefrontWarnings(deps) };
      },
    },
  });
}
