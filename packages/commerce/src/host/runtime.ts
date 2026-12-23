import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";

import { CommerceUnavailableError, readOwnedCommerceOrder, type CommerceServer } from "../catalog/index.js";
import { createCommerceAttentionReader } from "./attention.js";
import { commerceWebhookUrl, type CommerceBinding, type CommerceBindings } from "./binding.js";
import type { CommerceParts } from "./parts.js";
import type { CommerceRuntime, CommerceStorefrontStatus } from "./types.js";

interface RuntimeContext { parts: CommerceParts; bindings: CommerceBindings; kick: () => void }

const UNREADABLE = { active: false, ready: false, reason: "Commerce configuration could not be read; checkout is unavailable while the site remains online." };

async function readyServer({ parts, current }: { parts: CommerceParts; current: CommerceBinding | null }): Promise<CommerceServer> {
  const { poolProblem } = parts.storage;
  if (poolProblem) throw new CommerceUnavailableError(poolProblem);
  if (!current) throw new CommerceUnavailableError("The store owner needs to configure a payment account and deployed HTTPS site before checkout can accept payments.");
  const problem = await current.problem();
  if (problem) throw new CommerceUnavailableError(problem);
  return current.server;
}

/** Current checkout admission and merchant binding, without operator attention scans. */
async function readStatus({ parts, bindings }: Pick<RuntimeContext, "parts" | "bindings">): Promise<CommerceStorefrontStatus> {
  try {
    const current = await bindings.resolve();
    if (!current) return { active: await parts.isActive(), ready: false, reason: "Commerce has no configured payment account and deployed HTTPS site." };
    const status = await current.server.status();
    const problem = status.active ? parts.storage.poolProblem ?? await current.problem() : null;
    const checkoutOrigin = new URL(current.config.publicOrigin).origin;
    const webhookUrl = commerceWebhookUrl({ origin: checkoutOrigin, siteId: parts.host.scope.siteId, config: current.config });
    return { ...status, ...(problem ? { ready: false, reason: problem } : {}), webhookUrl, checkoutOrigin };
  } catch (error) {
    parts.warn(`Commerce configuration could not be read; checkout remains unavailable. Cause: ${describeErrorForLog({ err: error })}`);
    return { ...UNREADABLE };
  }
}

function operatorStatus({ parts, bindings }: Pick<RuntimeContext, "parts" | "bindings">): CommerceRuntime["status"] {
  const { host, ledger, storage } = parts;
  const needsAttention = createCommerceAttentionReader({ ledger, scope: host.scope, storage: storage.state, now: () => host.clock.nowMs() });
  return async () => {
    try {
      return { ...await readStatus({ parts, bindings }), needsAttention: await needsAttention() };
    } catch (error) {
      parts.warn(`Commerce status could not be read; checkout remains unavailable. Cause: ${describeErrorForLog({ err: error })}`);
      return { ...UNREADABLE };
    }
  };
}

/** A successful write may leave a payment to settle, so it wakes the worker. */
function checkoutWrites({ checkout, kick }: { checkout: () => Promise<CommerceServer>; kick: () => void }): Pick<CommerceRuntime, "createOrder" | "pay"> {
  const execute = async <Result>(write: (server: CommerceServer) => Promise<Result>): Promise<Result> => {
    const result = await write(await checkout());
    kick();
    return result;
  };
  return {
    createOrder: (input) => execute((server) => server.createOrder(input)),
    pay: (input) => execute((server) => server.pay(input)),
  };
}

const originOf = (current: CommerceBinding | null): string | null => current ? new URL(current.config.publicOrigin).origin : null;

export function createCommerceRuntime({ parts, bindings, kick }: RuntimeContext): CommerceRuntime {
  const { host, orders, orderPayments, storage, isActive } = parts;
  const checkoutServer = async () => readyServer({ parts, current: await bindings.resolve() });
  const readOrder: CommerceRuntime["readOrder"] = (input) => readOwnedCommerceOrder({
    deps: { ...host.scope, orders, orderPayments, payments: bindings.payments.payments }, ...input,
  });
  return {
    // One request keeps origin, admission and action on one merchant binding.
    forRequest: () => {
      let selected: Promise<CommerceBinding | null> | undefined;
      let ready: Promise<CommerceServer> | undefined;
      const current = () => selected ??= bindings.resolve();
      const checkout = () => ready ??= current().then((value) => readyServer({ parts, current: value }));
      return {
        readOrder,
        checkoutOrigin: async () => originOf(await current()),
        activate: async () => (await checkout()).activate(),
        ...checkoutWrites({ checkout, kick }),
      };
    },
    ...checkoutWrites({ checkout: checkoutServer, kick }),
    readOrder,
    activate: async () => {
      const status = await (await checkoutServer()).activate();
      if (status.ready) kick();
      return status;
    },
    status: operatorStatus({ parts, bindings }),
    // A disabled storefront reads only the host's switch.
    storefrontStatus: async () => await isActive() ? readStatus({ parts, bindings }) : { active: false, ready: false, reason: null },
    checkoutOrigin: async () => originOf(await bindings.resolve()),
    resolveReceiver: () => storage.state.payments && !storage.state.closed ? bindings.receiver() : null,
  };
}
