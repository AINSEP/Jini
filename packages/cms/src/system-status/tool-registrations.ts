import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireToolPermission,
  ToolPermissionDeniedError, type AgentToolDefinition, type AgentToolSideEffect, type ToolContributor,
  type ToolExecutionContext, type ToolRegistration,
} from '@jini-ai/core';
import type { AuthorizeFn } from '@jini-ai/core/contracts/events';
import { forbiddenRule, withModelFacingErrors } from '@jini-ai/core/model-facing-tool-errors';
import type { ToolMetadataById } from '@jini-ai/core';
import { readDeploymentOverview, type DeploymentOverviewSnapshotDeps } from './deployment-overview.js';
import { readObservabilityStatus, type ObservabilityStatusDeps } from './observability-status.js';

export type { DeploymentOverviewSnapshotDeps, ObservabilityStatusDeps };

const READ_PERMISSION = 'system.read';
const EMPTY_INPUT = { type: 'object', additionalProperties: false, properties: {} } as const;

const statusTools = [
  { name: 'system_get_deployment_overview',
    description: 'Reads the deployment overview for this instance: runtime mode, production readiness, storage paths, site-key source, and whether the owner still uses the default password. Reports environment variable presence only.' },
  { name: 'system_get_module_status',
    description: 'Reads the boot readiness snapshot and each module’s lifecycle status. Includes module failures even when overall readiness is false.' },
  { name: 'system_get_observability_status',
    description: 'Reads whether observability is enabled and the telemetry providers’ export status, including OpenTelemetry where configured.' },
] as const;

const catalog = indexCatalogById({ catalog: statusTools.map(tool => ({
  ...tool, sideEffects: 'none', authorization: { permission: READ_PERMISSION }, inputSchema: EMPTY_INPUT,
} satisfies AgentToolDefinition)) });

export const systemStatusToolMetadata = {
  system_get_deployment_overview: {
    search: { keywords: 'deployment overview runtime production local default owner password site key source environment storage readiness' },
    approval: { class: 'read', confirmation: 'direct' },
  },
  system_get_module_status: {
    search: { keywords: 'boot module status startup lifecycle readiness failed degraded ready health critical module list' },
    approval: { class: 'read', confirmation: 'direct' },
  },
  system_get_observability_status: {
    search: { keywords: 'observability status opentelemetry otel export telemetry tracing enabled providers monitoring' },
    approval: { class: 'read', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById;

const derivedRisk = new Map<string, AgentToolSideEffect>(statusTools.map(({ name }) => [name, 'none']));

export interface SystemStatusToolDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  deployment: DeploymentOverviewSnapshotDeps;
  observabilityStatus: ObservabilityStatusDeps;
  getReadinessSnapshot: () => { readonly ok: boolean };
}

function permit({ deps, ctx, entityType }: { deps: SystemStatusToolDeps; ctx: ToolExecutionContext; entityType: string }, _optional = {}) {
  return requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: deps.authorize }),
    workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: READ_PERMISSION,
  }, { entityType });
}

export function buildSystemStatusRegistrations(deps: SystemStatusToolDeps, _optional = {}): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: 'system-status', catalogModule: 'system-status/tool-registrations.ts', catalog, derivedRisk,
    metadata: systemStatusToolMetadata,
    handlers: withModelFacingErrors({ handlers: {
      system_get_deployment_overview: async ctx => {
        await permit({ deps, ctx, entityType: 'deployment-status' });
        return readDeploymentOverview({ deps: deps.deployment });
      },
      system_get_module_status: async ctx => {
        await permit({ deps, ctx, entityType: 'boot-module' });
        return deps.getReadinessSnapshot();
      },
      system_get_observability_status: async ctx => {
        await permit({ deps, ctx, entityType: 'observability' });
        return readObservabilityStatus({ deps: deps.observabilityStatus, principalId: ctx.principal.id });
      },
    }, rules: [forbiddenRule({ domainPrefix: 'SYSTEM_STATUS', error: ToolPermissionDeniedError })] }),
  });
}

/** Bind the host's live readers while keeping catalog assembly independent of runtime state. */
export function contributeSystemStatusTools<HostDeps>({ bind }: { bind: (deps: HostDeps) => SystemStatusToolDeps }, _optional = {}): ToolContributor<HostDeps, unknown> {
  return { domain: 'system-status', risk: derivedRisk, build: deps => buildSystemStatusRegistrations(bind(deps)) };
}
