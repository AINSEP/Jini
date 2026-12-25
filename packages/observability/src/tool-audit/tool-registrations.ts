import {
  buildDomainRegistrations,
  indexCatalogById,
  requireNoInput,
  ToolInputError,
  type AgentToolDefinition,
  type AgentToolSideEffect,
  type ToolMetadataById,
  type ToolRegistration,
} from '@jini-ai/core';
import type { ToolGapsToolDeps } from '@jini-ai/core/contracts/site/assistant-host-ports';

const TOOL_ID = 'tool_gaps_list';

export const toolGapsDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map([[TOOL_ID, 'none']]);

export const toolGapsAgentToolCatalog: AgentToolDefinition[] = [{
  name: TOOL_ID,
  purpose: 'List recent native-tool audit entries and tool gaps.',
  description: `List recent Bash, shell, or direct file edit/write gaps (tool_gap) and other native tool use (native_tool_used).
Use when: The owner wants to audit native tool use or identify missing approved tool surfaces.
Don't use when: The goal is to execute a tool or retrieve the original command arguments.
Arguments: None.
Returns: Audit entries with time, site, chat ID, provider, tool, redacted summary, and any agent explanation.
Side effects: None.
Fails when: The caller is not the owner or audit storage is unavailable.`,
  sideEffects: 'none',
  authorization: { permission: 'system.read' },
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
}];

export interface ToolGapsRegistrationOptions {
  readonly metadata?: ToolMetadataById;
  readonly description?: string;
}

/** Read redacted native-tool audit entries through the same host reader as the admin surface. */
export function buildToolGapsRegistrations(
  { workspaceId, ownerPrincipalId, toolGaps }: ToolGapsToolDeps,
  { metadata, description }: ToolGapsRegistrationOptions = {},
): ToolRegistration[] {
  const catalog = toolGapsAgentToolCatalog.map(entry => ({
    ...entry, description: description ?? entry.description,
  }));
  return buildDomainRegistrations({
    domain: 'tool-gaps',
    catalogModule: 'tool-audit/tool-registrations.ts',
    catalog: indexCatalogById({ catalog }),
    derivedRisk: toolGapsDerivedRisk,
    ...(metadata ? { metadata } : {}),
    handlers: {
      async [TOOL_ID]({ principal, input }) {
        // Internal callers may invoke the handler without the registry's policy check.
        if (principal.id !== await ownerPrincipalId) {
          throw new ToolInputError({ message: 'Only the owner can read tool gaps.' });
        }
        requireNoInput({ input });
        // Tell the owner when missing storage prevents an audit read.
        if (!toolGaps) {
          throw new ToolInputError({ message: 'Tool gap audit storage is unavailable.' });
        }
        return { entries: await toolGaps.list({ workspaceId, principalId: principal.id }, {}) };
      },
    },
  }).map(registration => ({
    ...registration,
    policy: {
      authorize: async ({ principal }) => principal.id === await ownerPrincipalId ? 'allow' : 'deny',
    },
  }));
}
