import { commerceConfigurationKey, readCommerceDrain, selectCommerceDrain, type CommerceConfiguration } from "../catalog/merchant-drain.js";
import { createCommerceServer, readCommerceConfiguration, type CommerceServer, type PayOrderDeps } from "../catalog/index.js";
import {
  createPaymentsService, createProviderContexts, createWebhookReceiver, paymentError,
  type PaymentScope, type PaymentsAlertPort, type ProviderContextPort, type WebhookReceiver,
} from "../payments/kernel.js";
import type { CommerceParts } from "./parts.js";

export interface CommerceBinding {
  config: CommerceConfiguration;
  server: CommerceServer;
  receiver: WebhookReceiver;
  contexts: ProviderContextPort;
  problem(): Promise<string | null>;
}
export type ResolveBinding = () => Promise<CommerceBinding | null>;

const MAX_ALERT_KEYS = 1000;

/** URLs come from the owner-configured HTTPS origin, never from a request's Host or query. */
export function commerceWebhookUrl({ origin, siteId, config, prefix }: { origin: string; siteId: string; config: CommerceConfiguration; prefix: string }): string {
  return `${origin}${prefix}/payments/webhooks/${encodeURIComponent(siteId)}/${config.providerId}/${config.mode}`;
}

function providerContexts(
  { parts, config }: { parts: CommerceParts; config: CommerceConfiguration },
  optional: { orderId?: string } = {},
): ProviderContextPort {
  const { host } = parts;
  const origin = new URL(config.publicOrigin).origin;
  const order = optional.orderId === undefined ? "" : `?orderId=${encodeURIComponent(optional.orderId)}`;
  return createProviderContexts({
    bindings: () => Object.fromEntries(host.paymentProviders().map((item) => [item.module.id, item.pluginId])),
    configFor: () => host.providerConfig,
    httpClient: host.httpClient,
    now: () => host.clock.nowMs(),
    urlsFor: () => ({
      webhookUrl: commerceWebhookUrl({ origin, siteId: host.scope.siteId, config, prefix: parts.webhooks.publicPrefix }),
      returnUrl: `${origin}/commerce/return${order}`,
      cancelUrl: `${origin}/commerce/cancel${order}`,
    }),
  });
}

/** Raises each alert once, forgetting the oldest so the memory stays bounded. */
function createAlerts({ warn }: { warn: (message: string) => void }): PaymentsAlertPort {
  const alerted = new Set<string>();
  return {
    raise: async ({ alert }) => {
      const key = JSON.stringify([alert.kind, alert.paymentId ?? alert.detail]);
      if (alerted.has(key)) return;
      if (alerted.size >= MAX_ALERT_KEYS) alerted.delete(alerted.values().next().value!);
      alerted.add(key);
      warn(`Payment settlement needs attention: ${JSON.stringify(alert)}`);
    },
  };
}

/** Inbox application and projection need no selected merchant; only a provider retrieval does. */
function createSharedDeps({ parts, resolve }: { parts: CommerceParts; resolve: ResolveBinding }) {
  const { host, ledger, providers } = parts;
  return {
    ledger,
    providers,
    contexts: {
      resolve: async (input: Parameters<ProviderContextPort["resolve"]>[0]) => {
        const current = await resolve();
        return current ? current.contexts.resolve(input) : {
          ok: false as const,
          error: paymentError({ code: "NO_CREDENTIALS_CONFIGURED", message: "Restore the original payment configuration to resume provider reconciliation." }),
        };
      },
    },
    now: () => host.clock.nowMs(),
    newId: () => host.idGen.newId(),
    grants: {
      mint: async (): Promise<string> => { throw new Error("Refunds, capture and void are unavailable in one-time checkout."); },
      redeem: async () => false,
    },
  };
}

function createPayments({ parts, resolve }: { parts: CommerceParts; resolve: ResolveBinding }) {
  const { host, orders, orderPayments, warn } = parts;
  const sharedDeps = createSharedDeps({ parts, resolve });
  const alerts = createAlerts({ warn });
  const payments = createPaymentsService(sharedDeps, { alerts });
  return { sharedDeps, alerts, payments, settle: { orders, orderPayments, payments, alerts, clock: host.clock } };
}
export type CommercePayments = ReturnType<typeof createPayments>;

interface BindingState {
  parts: CommerceParts;
  payments: CommercePayments;
  kick: () => void;
  binding: CommerceBinding | undefined;
  problem: string | null;
  checked: boolean;
  warned: string | null;
}

/** Warns about an enabled store's configuration problem once until it changes. */
async function reportConfiguration({ state }: { state: BindingState }): Promise<void> {
  const { problem, parts } = state;
  if (!problem) { state.warned = null; return; }
  if (problem === state.warned || !await parts.isActive()) return;
  state.warned = problem;
  parts.warn(problem);
}

function sameConfiguration({ a, b }: { a: CommerceConfiguration; b: CommerceConfiguration | null }): boolean {
  return commerceConfigurationKey({ config: a }) === commerceConfigurationKey({ config: b });
}

function reusable({ state, configured }: { state: BindingState; configured: CommerceConfiguration | null }): boolean {
  if (!state.binding || state.problem) return false;
  return (!state.parts.storage.state.payments || state.checked) && sameConfiguration({ a: state.binding.config, b: configured });
}

/** The configured merchant, or the one an unfinished payment was started with. */
async function selectConfiguration({ state, configured }: { state: BindingState; configured: CommerceConfiguration | null }): Promise<CommerceConfiguration | null> {
  const { host, ledger, storage } = state.parts;
  const recorded = storage.state.payments
    ? await readCommerceDrain({ ledger, workspaceId: host.scope.workspaceId }, { configured })
    : null;
  const selection = selectCommerceDrain({ configured, previous: state.binding?.config ?? null, recorded });
  state.problem = selection.problem;
  await reportConfiguration({ state });
  state.checked = storage.state.payments;
  return selection.config;
}

function createMerchant({ state, config }: { state: BindingState; config: CommerceConfiguration }) {
  const { host, products, prices, orders, orderPayments, priceRefs, isActive, storage, warn } = state.parts;
  const scope: PaymentScope = { ...host.scope, providerId: config.providerId, providerAccountId: config.accountId, mode: config.mode };
  const contexts = providerContexts({ parts: state.parts, config });
  const deps = { ...state.payments.sharedDeps, contexts };
  const payOrderDeps = ({ orderId }: { orderId: string }): PayOrderDeps => ({
    orders, prices, priceRefs, orderPayments, settle: state.payments.settle,
    payments: createPaymentsService({ ...deps, contexts: providerContexts({ parts: state.parts, config }, { orderId }) }),
  });
  const server = createCommerceServer({
    scope, publicOrigin: config.publicOrigin, isActive, ensureSchema: storage.ensureSchema,
    checkoutDeps: { products, prices, orders, clock: host.clock, idGen: host.idGen }, payOrderDeps, warn,
  });
  return { scope, contexts, deps, server };
}

/** A webhook is verified against the open payment's own merchant before the configured one. */
function createReceiver({ state, scope, deps }: { state: BindingState; scope: PaymentScope; deps: CommercePayments["sharedDeps"] }): WebhookReceiver {
  const { host, ledger } = state.parts;
  const receiver = createWebhookReceiver({
    ...deps,
    endpoints: {
      resolve: async (path) => {
        if (path.siteId !== host.scope.siteId || (path.endpointId !== "test" && path.endpointId !== "live")) return null;
        const mode = path.endpointId;
        const open = await ledger.transaction({
          fn: (tx) => tx.findOpenPayment({ workspaceId: host.scope.workspaceId }, { siteId: path.siteId, providerId: path.providerId, mode }),
        });
        if (open) {
          return { workspaceId: open.workspaceId, siteId: open.siteId, providerId: open.providerId,
            providerAccountId: open.providerAccountId, mode: open.mode };
        }
        return path.providerId === scope.providerId && mode === scope.mode ? scope : null;
      },
    },
  });
  return {
    resolveEndpoint: receiver.resolveEndpoint,
    receive: async (input, options) => {
      const result = await receiver.receive(input, options);
      if (result.status === 200) state.kick();
      return result;
    },
  };
}

async function bindingProblem(
  { state, scope, contexts }: { state: BindingState; scope: PaymentScope; contexts: ProviderContextPort },
): Promise<string | null> {
  if (state.problem) return state.problem;
  const registered = state.parts.providers.get({ id: scope.providerId });
  if (!registered) return "The selected payment provider is disabled, detached, or unavailable. Enable its plugin before accepting checkout.";
  const resolved = await contexts.resolve({ scope, provider: registered.provider });
  return resolved.ok ? null : "Payment provider settings do not match the selected account and mode, or required keys are unavailable.";
}

async function bind({ state }: { state: BindingState }): Promise<CommerceBinding | null> {
  const { host, storage } = state.parts;
  if (storage.state.closed) return null;
  await host.settings.ready;
  await storage.probe();
  const configured = await readCommerceConfiguration({ settingsRepo: host.settings.repo, workspaceId: host.scope.workspaceId });
  if (state.binding && reusable({ state, configured })) {
    await state.binding.server.activate();
    return state.binding;
  }
  const config = await selectConfiguration({ state, configured });
  if (!config) return null;
  if (state.binding && sameConfiguration({ a: state.binding.config, b: config })) return state.binding;
  const { scope, contexts, deps, server } = createMerchant({ state, config });
  // Preparation follows an enabled configuration change; a disabled store runs no DDL.
  await server.activate();
  const receiver = createReceiver({ state, scope, deps });
  state.binding = { config, server, receiver, contexts, problem: () => bindingProblem({ state, scope, contexts }) };
  return state.binding;
}

/** Holds the current merchant binding and the payment services that resolve through it. */
export function createCommerceBinding({ parts, kick }: { parts: CommerceParts; kick: () => void }) {
  const resolve: ResolveBinding = () => bind({ state });
  const state: BindingState = {
    parts, kick, payments: createPayments({ parts, resolve }),
    binding: undefined, problem: null, checked: false, warned: null,
  };
  return { resolve, payments: state.payments, receiver: (): WebhookReceiver | null => state.binding?.receiver ?? null };
}
export type CommerceBindings = ReturnType<typeof createCommerceBinding>;
