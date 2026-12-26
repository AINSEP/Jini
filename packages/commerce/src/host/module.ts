import { registerPaymentsWebhookRoute } from "../http/payments-webhook.js";
import { createPaymentsOperator } from "../payments/kernel.js";
import type { PaymentsMigrationKernel } from "../payments/ledger/sql/migrations/index.js";
import { createCommerceBinding, type CommerceBindings } from "./binding.js";
import { createCommerceCatalogReader } from "./catalog-reader.js";
import { createCommerceParts, type CommerceParts } from "./parts.js";
import { createCommerceRuntime } from "./runtime.js";
import { createSettlement } from "./settlement.js";
import { registerCommerceStorefront } from "./storefront.js";
import { createCommerceToolRegistrations } from "./tools.js";
import type { CommerceModule, CommerceModuleHost, CommerceModuleOptional } from "./types.js";
import { createCommerceHostWorker } from "./worker.js";

type Worker = ReturnType<typeof createCommerceHostWorker>;

/** The first database work: finds what an earlier run left and starts draining it. */
async function warm(
  { parts, bindings, worker }: { parts: CommerceParts; bindings: CommerceBindings; worker: Worker },
): Promise<void> {
  const { storage, isActive, logger } = parts;
  try {
    await storage.probe();
    if (await isActive()) await (await bindings.resolve())?.server.activate();
    else if (storage.state.payments) await storage.ensurePaymentSchema();
    if (!storage.state.payments) return;
    await bindings.resolve();
    await worker.kick();
  } catch (error) {
    logger.warn({ message: "Commerce is unavailable; the rest of the site remains online." }, { error });
  }
}

/** Starts the warm-up now or when the host says, and closes in an order that lets a pass finish. */
function createLifecycle(
  context: { parts: CommerceParts; bindings: CommerceBindings; worker: Worker },
  optional: CommerceModuleOptional,
): () => Promise<void> {
  let warming: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  const start = (): void => {
    if (!closing) warming ??= warm(context);
  };
  if (optional.deferBackgroundWork) optional.deferBackgroundWork({ start });
  else start();
  const shutdown = async (): Promise<void> => {
    await warming;
    await context.worker.close();
    // The running pass still resolves its payment context while it drains, so mark closed after it.
    context.parts.storage.state.closed = true;
    await context.parts.storage.settled();
  };
  return () => closing ??= shutdown();
}

/** Mounts the store as one module. It starts its own settlement worker; `close` stops it. */
export function createCommerceModule<Kernel extends PaymentsMigrationKernel>(
  host: CommerceModuleHost<Kernel>, optional: CommerceModuleOptional = {},
): CommerceModule {
  const parts = createCommerceParts({ host }, optional);
  const kick = (): void => { void worker.kick(); };
  const bindings = createCommerceBinding({ parts, kick });
  const worker = createCommerceHostWorker({
    kernel: host.kernel, database: host.database, scope: host.scope, ...host.worker,
    active: parts.isActive, warn: parts.warn,
    ...createSettlement({ parts, bindings }),
  }, {
    traceDiscoveredWork: true,
    ownership: optional.ownership,
    reporter: optional.reporter,
    observability: optional.trackOperation && { trackOperation: optional.trackOperation },
  });
  const runtime = createCommerceRuntime({ parts, bindings, kick });
  const catalog = createCommerceCatalogReader({ parts, bindings });
  return {
    runtime,
    toolRegistrations: createCommerceToolRegistrations({ parts, runtime, operator: createPaymentsOperator(bindings.payments.sharedDeps, { alerts: bindings.payments.alerts }) }),
    catalog,
    registerWebhooks: (router, options = {}) => {
      const prefix = options.prefix ?? "/api";
      registerPaymentsWebhookRoute({ app: router, deps: { resolveReceiver: runtime.resolveReceiver } }, { prefix });
      parts.webhooks.publicPrefix = options.publicPrefix ?? prefix;
    },
    registerStorefront: (router, web) => {
      registerCommerceStorefront({ router, web, workspaceId: host.scope.workspaceId, runtime, catalog,
        ports: { newId: () => host.idGen.newId(), logger: parts.logger } }, optional);
    },
    close: createLifecycle({ parts, bindings, worker }, optional),
  };
}
