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
  purpose: "Check workspace commerce setup status, available payment providers, and checkout readiness.",
  description: `Checks store and commerce setup status, registered payment providers, capability availability, and optional checkout readiness for this workspace.
Use when: Determining whether payment providers are composed and whether checkout, subscriptions, webhook reconciliation, or revenue reporting are currently available. Provider discovery alone does not mean checkout is ready.
Don't use when: Creating products or prices — use commerce_create_product or commerce_create_price instead; inspecting payment transactions or payment provider details — use commerce_payments_get or commerce_payments_list_providers instead.
Arguments: Takes no arguments (empty object {}).
Returns: { contractVersion, workspaceId, paymentRuntime: { status, reason }, providers, checkout?, configuration: { status, schema, reason }, capabilities: { providerDiscovery, checkout, subscriptions, webhookReconciliation, revenue } }. When checkout is present it includes { active, ready, reason, webhookUrl?, needsAttention? } (up to 10 needsAttention entries).
Side effects: None; read-only status lookup that moves no money, returns no credentials, runs no activation or migrations, and modifies no configuration.
Fails when: Caller lacks admin.integrations.manage permission (ForbiddenError), checkout status belongs to a different workspace (COMMERCE_UNAVAILABLE), or an injected status/provider runtime throws.`,
  metadata: {
    search: {
      keywords: "store status commerce setup payment providers checkout readiness",
      queries: [
        "Is checkout and payment processing set up on my store yet?",
        "Which payment providers and commerce features are available in this workspace?",
      ],
    },
  },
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
