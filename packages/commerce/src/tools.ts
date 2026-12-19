import { buildDomainRegistrations, indexCatalogById, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolRegistration, type AgentToolDefinition } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission, type LegacyToolAuthorizeFn as AuthorizeFn } from "@jini-ai/core";
import { readCommerceStatus } from "./catalog/status.js";
import type { CommerceCheckoutReadiness } from "./catalog/contracts.js";
import type { CommercePaymentRuntimePort } from "@jini-ai/core/contracts/site/commerce";
import { CommerceUnavailableError } from "./catalog/plugin-server.js";
import type { PaymentScope } from "./payments/contract/scope.js";
export * from "./catalog-tools.js";

/** Narrow provider-discovery port; no payment, refund or credential operations. */
export interface Deps { workspaceId: string; authorize: AuthorizeFn; paymentRuntime?: (CommercePaymentRuntimePort) | undefined;
  commerce?: { status(): Promise<CommerceCheckoutReadiness & { readonly scope?: PaymentScope }> }; }

/** Catalog for the admin service exposed through this standalone contributor. */
export const catalog: AgentToolDefinition[] = [{
  name: "commerce_get_status",
  description: "Checks store and commerce setup status and available payment providers. Call to ask whether checkout, subscriptions, webhooks or revenue reporting are supported yet. Returns {contractVersion, workspaceId, paymentRuntime, providers, configuration, capabilities}, with unavailable capabilities explicitly marked. The optional checkout field reports activated checkout readiness. Read-only: no money is moved, credentials returned, or configuration changed. Provider discovery alone does not mean checkout is configured.",
  sideEffects: "none",
  authorization: { permission: "admin.integrations.manage" },
  inputExample: {},
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
}];
/** Independently derived from the service calls below. */
export const derivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map([
  // readCommerceStatus -> paymentRuntime.listProviders: reads the runtime provider catalog only.
  // commerce.status reads operational readiness; hosts must not run activation/migrations here.
  ["commerce_get_status", "none"],
]);
/**
 * Builds the handler with injectable admin-service dependencies.
 * @param deps - Workspace, authorization and service ports.
 * @returns One registration; readOnly follows the independently checked risk.
 * @throws Authorization and service failures propagate; absence is returned as a read model.
 * @complexity O(1) wiring; handler cost follows the wrapped service.
 */
export function buildRegistrations(deps: Deps, _optional: Record<string, never> = {}): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: "commerce-get-status", catalogModule: "features/commerce/status-tool.ts",
    catalog: indexCatalogById({ catalog }), derivedRisk,
    handlers: { commerce_get_status: async ctx => {
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "admin.integrations.manage" }, { entityType: "integration" });
      const checkout = await deps.commerce?.status();
      if (checkout?.scope && checkout.scope.workspaceId !== deps.workspaceId) throw new CommerceUnavailableError("Commerce status belongs to another workspace.");
      return readCommerceStatus({ workspaceId: deps.workspaceId, resolvePaymentRuntime: () => deps.paymentRuntime ?? null },
        (checkout ? { checkout: { active: checkout.active, ready: checkout.ready, reason: checkout.reason,
          ...(checkout.webhookUrl === undefined ? {} : { webhookUrl: checkout.webhookUrl }),
          ...(checkout.needsAttention === undefined ? {} : { needsAttention: checkout.needsAttention.slice(0, 10) }) } } : {}));
    } },
  });
}
/** Installs this distinct domain without replacing its existing sibling tools. */
export function contributeCommerceGetStatusTools(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): { domain: string; build: typeof buildRegistrations; risk: DerivedRiskByToolId } {
  return { domain: "commerce-get-status", build: buildRegistrations, risk: derivedRisk };
}
