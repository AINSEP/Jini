import type { AgentToolSideEffect, ToolRegistration } from "@jini-ai/core";
import type { HumanConfirmSpec } from "@jini-ai/core/contracts/site/human-confirm";
import { toolMetadata } from "@jini-ai/core/tool-metadata/commerce";
import { tableExists } from "@jini-ai/db/kernel";

import { commerceCatalogDerivedRisk } from "../catalog-tools.js";
import { toMajorString } from "../money/money.js";
import type { PaymentsOperatorPort } from "../payments/kernel.js";
import { buildCommerceResolutionRegistrations, type CommerceResolutionApprovalDescription, type CommerceResolutionToolsRequired } from "../payments/tools/resolve-unknown.js";
import { buildCommerceCatalogRegistrations, buildRegistrations, derivedRisk as statusRisk } from "../tools.js";
import type { CommerceParts } from "./parts.js";
import type { CommerceRuntime } from "./types.js";

/** What a host declares for the module's tools before any database work happens. */
export const commerceToolContribution = {
  risk: new Map<string, AgentToolSideEffect>([
    ...statusRisk, ...commerceCatalogDerivedRisk, ["commerce_resolve_unknown", "mutates-durable-state"],
  ]) as ReadonlyMap<string, AgentToolSideEffect>,
  metadata: toolMetadata,
};

/** The card a person approves before a payment outcome is recorded. */
export function describeResolutionApproval(description: CommerceResolutionApprovalDescription): HumanConfirmSpec {
  return {
    toolId: "commerce_resolve_unknown", errorCode: "COMMERCE", title: "Record this verified payment outcome?",
    details: [
      { label: "Order", value: description.orderId }, { label: "Payment", value: description.paymentId },
      { label: "Amount", value: `${description.amount.currency} ${toMajorString({ money: description.amount })}` },
      { label: "Mode", value: description.mode }, { label: "Outcome", value: description.outcome },
      { label: "Verification reason", value: description.reason },
    ],
    warning: "Approve only after verifying this exact payment in the provider dashboard or with provider support. A succeeded outcome can fulfill the order.",
    confirmLabel: "Record verified outcome",
  };
}

export type CommerceToolPorts = Pick<CommerceResolutionToolsRequired, "authorize" | "askHuman">;

/** The payment a resolution acts on, read from storage for this workspace and site, never from tool input. */
function resolutionTarget({ parts }: { parts: CommerceParts }): CommerceResolutionToolsRequired["targetFor"] {
  const { host, orderPayments } = parts;
  const { workspaceId, siteId } = host.scope;
  return async ({ orderId }) => {
    if (!await tableExists({ kernel: host.kernel, table: "commerce_order_payments" })) return null;
    const row = await orderPayments.findByOrder({ workspaceId, orderId });
    if (!row?.paymentId || row.workspaceId !== workspaceId || row.siteId !== siteId) return null;
    return { paymentId: row.paymentId, amount: row.amount, scope: { workspaceId: row.workspaceId, siteId: row.siteId,
      providerId: row.providerId, providerAccountId: row.providerAccountId, mode: row.mode } };
  };
}

function providerDiscovery({ parts }: { parts: CommerceParts }) {
  return {
    listProviders: () => parts.providers.list().map(({ provider }) => ({
      id: provider.id, displayName: provider.displayName,
      capabilities: { refunds: provider.capabilities.refunds, tokenization: false, recurring: false,
        confirmation: provider.capabilities.confirmation, currencies: provider.capabilities.currencies, webhooks: true },
    })),
  };
}

export function createCommerceToolRegistrations(
  { parts, runtime, operator }: { parts: CommerceParts; runtime: CommerceRuntime; operator: Pick<PaymentsOperatorPort, "resolveUnknown"> },
): (required: CommerceToolPorts) => ToolRegistration[] {
  const { host, products, prices } = parts;
  const { workspaceId } = host.scope;
  return ({ authorize, askHuman }) => [
    ...buildRegistrations({ workspaceId, authorize, commerce: runtime, paymentRuntime: providerDiscovery({ parts }) }),
    ...buildCommerceResolutionRegistrations({ workspaceId, authorize, askHuman, operator, targetFor: resolutionTarget({ parts }) }),
    ...buildCommerceCatalogRegistrations({ workspaceId, authorize, commerce: runtime, products, prices, clock: host.clock, idGen: host.idGen }),
  ];
}
