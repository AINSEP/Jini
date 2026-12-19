import { hostToolDiscovery } from './discovery-metadata.js';
import { defineTool } from "@jini-ai/core";
import type { ProviderSettingFieldProjection, ProviderStatusRow, ProviderStatusPorts } from "@jini-ai/core/contracts/site/lifecycle-host-tools";
export type { ProviderSettingFieldProjection, ProviderStatusRow, ProviderStatusPorts };
/**
 * @file `provider_status` (2026-10-25): a read-only, vendor-neutral answer to "is my analytics /
 * error tracking / tracing provider set up?" for every provider plugin (a plugin whose manifest
 * declares provider settings). Presence only: configured or not, which required fields are missing,
 * where it is saved, whether the plugin is on, its quarantine reason if the host quarantined it.
 * Never a setting value: hosts and endpoints can carry private tenant URLs, and secrets never leave
 * the server. Agent plugins (content/agent-plugins/<vendor>/) name the vendor; this tool names none.
 */
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, ToolInputError, type AgentToolDefinition, type DerivedRiskByToolId, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";
import type { ToolMetadataById } from '@jini-ai/core';
export const PROVIDER_STATUS_TOOL_ID = "provider_status";

/** @agent-note Product vocabulary and navigation belong to the host, including descriptions and refusal text. */
export interface ProviderStatusMessages {
  readonly description: string;
  readonly pluginIdDescription: string;
  readonly unknownPlugin: (required: { pluginId: unknown }) => string;
  readonly unexpectedInput: string;
}
/** @agent-note The host supplies the permission name, reviewed metadata and an authorization port from the same host instance. */
export function createProviderStatusTools({ metadata: toolMetadata, authorization, messages, catalogModule }: {
  metadata: ToolMetadataById; authorization: { permission: string }; messages: ProviderStatusMessages; catalogModule: string;
}, _optional: Record<string, never> = {}) {
const providerStatusAgentToolCatalog: AgentToolDefinition[] = [defineTool({
  name: PROVIDER_STATUS_TOOL_ID,
  purpose: "Check which installed providers are configured and ready to use.",
    description: "Check which installed providers are configured and ready to use.\n" + messages.description + "\nUse when: You want to see whether a provider is configured.\nDon't use when: You need to change a provider’s settings. Open its setup controls.\nArguments: Omit the plugin ID to see all providers.\nReturns: Provider setup and availability details.\nSide effects: Reads settings without changing them.\nFails when: The provider is unknown, permission is denied, or the request has unexpected fields.",
    metadata: hostToolDiscovery(PROVIDER_STATUS_TOOL_ID, { title: "Check provider setup", search: { keywords: "provider status setup configured connection ready settings missing availability", queries: ["Is my installed provider configured yet?", "Which providers are ready to use?", "Check whether setup for this provider is still missing anything."] } }, toolMetadata),
  inputExample: {},
  sideEffects: "none",
  authorization: { permission: authorization.permission },
  inputSchema: { type: "object", additionalProperties: false, properties: { pluginId: { type: "string", minLength: 1, description: messages.pluginIdDescription } } },
})];

const providerStatusDerivedRisk: DerivedRiskByToolId = new Map([[PROVIDER_STATUS_TOOL_ID, "none"]]);

/** Optional pluginId filter; an unknown id is refused so the model never reads "not configured" for a typo. */
function selectRows({ rows, pluginId }: { rows: readonly ProviderStatusRow[]; pluginId: unknown }): { providers: readonly ProviderStatusRow[] } {
  if (pluginId === undefined) return { providers: rows };
  const row = rows.find((candidate) => candidate.pluginId === pluginId);
  if (!row) throw new ToolInputError({ message: messages.unknownPlugin({ pluginId }) });
  return { providers: [row] };
}

/** @complexity O(p) provider plugins; one settings read each in the port. */
function buildProviderStatusRegistrations({ ports }: { ports: ProviderStatusPorts }, _optional = {}): ToolRegistration[] {
  return buildDomainRegistrations({ metadata: toolMetadata, domain: "provider-status",
    catalogModule, catalog: indexCatalogById({ catalog: providerStatusAgentToolCatalog }), derivedRisk: providerStatusDerivedRisk,
    handlers: { [PROVIDER_STATUS_TOOL_ID]: async (ctx) => {
      const input = ctx.input === undefined ? {} : requireInputRecord({ input: ctx.input });
      if (Object.keys(input).some((key) => key !== "pluginId")) throw new ToolInputError({ message: messages.unexpectedInput });
      await ports.authorize(ctx);
      return selectRows({ rows: await ports.list({}), pluginId: input.pluginId });
    } },
  });
}

return { providerStatusAgentToolCatalog, providerStatusDerivedRisk, buildProviderStatusRegistrations };
}
