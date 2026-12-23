import { createConsoleLogger } from "@jini-ai/core/primitives";

import { commerceOrderPaymentRepoFor, commerceOrderRepoFor, commercePriceProviderRefRepoFor, commercePriceRepoFor, commerceProductRepoFor, commerceStorefrontFor } from "../catalog/sql/repo.js";
import { createKernelProviderRegistry, type KernelProviderRegistry } from "../payments/kernel.js";
import { sqlPaymentsLedger } from "../payments/ledger/sql/repo.sql.js";
import type { PaymentsMigrationKernel } from "../payments/ledger/sql/migrations/index.js";
import { createCommerceActivation, createCommerceStorage } from "./storage.js";
import type { CommerceHostPorts, CommerceModuleHost, CommerceModuleOptional } from "./types.js";

/** Takes the host's current provider list on each call; the registry rejects duplicate claims. */
function providerRegistry({ host }: { host: CommerceHostPorts }): KernelProviderRegistry {
  const current = () => createKernelProviderRegistry({ items: host.paymentProviders() });
  return { get: (input) => current().get(input), list: () => current().list() };
}

/** The repositories and state every part of the module shares. */
export function createCommerceParts<Kernel extends PaymentsMigrationKernel>(
  { host }: { host: CommerceModuleHost<Kernel> }, optional: CommerceModuleOptional = {},
) {
  const ports: CommerceHostPorts = host;
  const { kernel, scope } = ports;
  const logger = optional.logger ?? createConsoleLogger({ prefix: "[commerce]" });
  return {
    host: ports,
    webhooks: { publicPrefix: "/api" },
    logger,
    warn: (message: string): void => { logger.warn({ message }); },
    isActive: createCommerceActivation({ isEnabled: () => host.isEnabled(), logger }),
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
