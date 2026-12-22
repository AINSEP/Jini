import { commerceOrderPaymentRepoFor, commerceOrderRepoFor, commercePriceProviderRefRepoFor, commercePriceRepoFor, commerceProductRepoFor, commerceStorefrontFor } from "../catalog/sql/repo.js";
import { createKernelProviderRegistry, type KernelProviderRegistry } from "../payments/kernel.js";
import { sqlPaymentsLedger } from "../payments/ledger/sql/repo.sql.js";
import { createCommerceActivation, createCommerceStorage } from "./storage.js";
import type { CommerceModuleHost, CommerceModuleOptional } from "./types.js";

/** Takes the host's current provider list on each call; the registry rejects duplicate claims. */
function providerRegistry({ host }: { host: CommerceModuleHost }): KernelProviderRegistry {
  const current = () => createKernelProviderRegistry({ items: host.paymentProviders() });
  return { get: (input) => current().get(input), list: () => current().list() };
}

/** The repositories and state every part of the module shares. */
export function createCommerceParts({ host }: { host: CommerceModuleHost }, optional: CommerceModuleOptional = {}) {
  const { kernel, scope } = host;
  const warn = optional.warn ?? ((message: string) => console.warn(`[commerce] ${message}`));
  return {
    host,
    warn,
    isActive: createCommerceActivation({ isEnabled: () => host.isEnabled(), warn }, optional),
    storage: createCommerceStorage({ host }),
    providers: providerRegistry({ host }),
    ledger: sqlPaymentsLedger({ kernel }),
    products: commerceProductRepoFor({ kernel }),
    prices: commercePriceRepoFor({ kernel }),
    orders: commerceOrderRepoFor({ kernel }),
    orderPayments: commerceOrderPaymentRepoFor({ kernel }),
    priceRefs: commercePriceProviderRefRepoFor({ kernel }),
    catalog: commerceStorefrontFor({ kernel, workspaceId: scope.workspaceId }),
  };
}
export type CommerceParts = ReturnType<typeof createCommerceParts>;
