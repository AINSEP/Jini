/**
 * @file The `dns_replace_nameservers` agent tool: read the current nameservers, show the exact before
 * and after on the host's approval card, write through the registrar adapter, then check the delegation.
 */
import { arg, buildDomainRegistrations, defineTool, indexCatalogById, requireInputRecord, ToolInputError, type AgentToolSideEffect, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import type { ChatDeleteSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { toolMetadata } from "@jini-ai/core/tool-metadata/domain-dns";
import { applyNameserverChange, planNameserverChange, type DnsRegistrarConnection, type NameserverChangePlan } from "../index.js";
import type { DnsChangeToolDeps } from "./tool-deps.js";
import { authorizeDnsTool } from "./tool-permission.js";
import { toolInputPublicNames, type PublicNameValidators } from "./tools.js";

const TOOL_ID = "dns_replace_nameservers";

export const nameserverAgentToolCatalog = [
  defineTool({
    name: TOOL_ID,
    purpose: "Replace a domain's nameservers through its saved registrar connection.",
    description: `Replace all nameservers of a domain at its registrar.
Use when: The user wants the domain's DNS to be served by a different host and gave the new nameservers.
Don't use when: Only individual records change. Use dns_instructions.
Arguments: domain is the registered domain; nameservers is the complete new set (2 to 13 hostnames).
Returns: before and after nameserver sets, and either the outcome with the delegation check or, when the registrar is not supported, status not_supported with manual steps.
Side effects: After a person approves, writes the new nameserver set at the registrar. This moves the whole domain's DNS, including email.
Fails when: Invalid names raise ToolInputError. No approval card, unreadable current nameservers, or a set that changed since the card stops before any write.`,
    sideEffects: "mutates-durable-state", authorization: { permission: "deployments.publish" },
    inputSchema: arg.object({ description: "A domain and its complete new nameserver set.", properties: {
      domain: arg.string({ description: "Registered domain, such as example.com." }, { minLength: 1, maxLength: 254 }),
      nameservers: arg.array({ description: "Every nameserver the domain should have.", items: arg.string({ description: "Nameserver hostname." }, { minLength: 1, maxLength: 254 }) }, { minItems: 2, maxItems: 13, uniqueItems: true }),
    } }),
    inputExample: { domain: "example.com", nameservers: ["ns1.hosting.example.net", "ns2.hosting.example.net"] },
    usageNotes: "Use the real domain and the nameservers the new DNS host gave, not the example values.",
  }),
];
export const nameserverDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  // -> DnsRegistrar.setNameservers after a person approves.
  [TOOL_ID, "mutates-durable-state"],
]);

type Deps = DnsChangeToolDeps & { publicNames: PublicNameValidators };
interface Prepared { change: NameserverChangePlan; connection: DnsRegistrarConnection | null }

function readInput(input: unknown, publicNames: PublicNameValidators): { domain: string; nameservers: string[] } {
  const record = requireInputRecord({ input });
  const names = toolInputPublicNames({ validators: publicNames });
  const domain = names.readPublicDomain({ value: record.domain, errorPrefix: TOOL_ID });
  const list = record.nameservers;
  if (!Array.isArray(list) || list.length < 2 || list.length > 13) throw new ToolInputError({ message: `${TOOL_ID}: nameservers must list 2 to 13 hostnames.` });
  return { domain, nameservers: list.map(value => names.readPublicDomain({ value, errorPrefix: TOOL_ID })) };
}

async function prepare(deps: Deps, ctx: Parameters<ToolHandler>[0]): Promise<Prepared> {
  const input = readInput(ctx.input, deps.publicNames);
  await authorizeDnsTool({ deps, principalId: ctx.principal.id, permission: "deployments.publish" });
  const connection = (await deps.registrarFor?.({ domain: input.domain })) ?? null;
  const change = await planNameserverChange({ ...input, resolver: deps.resolver }, { connection: connection ?? undefined });
  return { change, connection };
}

/** Outcomes that write nothing and so need no card. */
function withoutWriting({ change }: Prepared): object | undefined {
  const sets = { domain: change.domain, before: change.before, after: change.after };
  if (!change.supported) return { ...sets, changed: false, status: "not_supported", message: "Changing nameservers is not supported by this registrar. Make the change by hand.", steps: change.instructions };
  if (change.plan.inventory !== "complete") return { ...sets, changed: false, status: "unreadable", message: "The current nameservers could not be read, so nothing was changed." };
  return change.plan.changes.length === 0 ? { ...sets, changed: false, status: "unchanged" } : undefined;
}

function card({ change, connection }: Prepared) {
  return {
    toolId: TOOL_ID, errorCode: "DNS", title: `Replace the nameservers of ${change.domain}?`,
    details: [{ label: "Registrar", value: connection!.registrar.label }, { label: "Current nameservers", value: change.before.join(", ") }, { label: "New nameservers", value: change.after.join(", ") }],
    warning: "This moves the whole domain's DNS, including its website and email.", confirmLabel: "Replace nameservers", danger: true,
  };
}

async function apply(deps: Deps, principalId: string, { change, connection }: Prepared): Promise<object> {
  // The grant may be revoked while the person reads the card.
  await authorizeDnsTool({ deps, principalId, permission: "deployments.publish" });
  const outcome = await applyNameserverChange({ change, connection: connection!, resolver: deps.resolver });
  return { domain: change.domain, before: change.before, after: change.after, changed: outcome.status === "applied", ...outcome };
}

function handler(deps: Deps, surfaces: ChatDeleteSurfaceDeps | undefined): ToolHandler {
  return async (ctx, optional) => {
    const prepared = await prepare(deps, ctx);
    const settled = withoutWriting(prepared);
    if (settled) return settled;
    if (!deps.approvalToolHandler || !surfaces) throw new ToolInputError({ message: `DNS_NO_CONFIRMATION_CHANNEL: ${TOOL_ID}: this host has not set up an approval card for this tool. Nothing was changed.` });
    return deps.approvalToolHandler<Prepared>({ surfaces, prepare: async () => prepared, describe: ({ prepared: shown }) => card(shown),
      run: ({ ctx: approved, prepared: shown }) => apply(deps, approved.principal.id, shown) }, { flag: "changed" })(ctx, optional);
  };
}

export function buildNameserverRegistrations(deps: Deps, optional: { surfaces?: ChatDeleteSurfaceDeps | undefined } = {}): ToolRegistration[] {
  return buildDomainRegistrations({ metadata: toolMetadata, domain: "domain-dns", catalogModule: "@jini-ai/devops/dns/site/nameserver-tools.ts",
    catalog: indexCatalogById({ catalog: nameserverAgentToolCatalog }), derivedRisk: nameserverDerivedRisk, handlers: { [TOOL_ID]: handler(deps, optional.surfaces) } });
}
