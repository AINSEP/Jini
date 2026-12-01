import type { AuthorizeFn } from '@jini-ai/core/contracts/events';
import { isNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';

/** What the GET route reads. `authorize` is the host's raw authorizer: the optional
 * `canSendTestError` probe needs its decision as a value, not as a refusal. */
export interface ObservabilityStatusDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  observability: ObservabilityPort;
  /** The fixed service identity reported while a provider backs the port (the host's product id). */
  serviceName: string;
  observabilityEnabled?: (() => boolean) | undefined;
  telemetryStatus?: ((required: Record<string, never>) => unknown) | undefined;
  sendTelemetryTest?: ((required: Record<string, never>) => Promise<unknown>) | undefined;
}

/** The GET body; optional keys are absent (not `undefined`) when their collaborator is unwired. */
export interface ObservabilityStatusBody {
  enabled: boolean;
  serviceName: string | null;
  providers?: unknown;
  canSendTestError?: boolean;
}

/** Reports provider status under the host's service identity. Provider configuration stays sealed. */
export async function readObservabilityStatus({ deps, principalId }: {
  deps: ObservabilityStatusDeps;
  principalId: string;
}, _optional = {}): Promise<ObservabilityStatusBody> {
  const enabled = deps.observabilityEnabled?.() ?? !isNoopObservabilityPort(deps.observability);
  const testAccess = deps.sendTelemetryTest ? await deps.authorize({ principalId,
    permission: 'system.write', workspaceId: deps.workspaceId, entityType: 'observability' }) : undefined;
  return {
    enabled,
    serviceName: enabled ? deps.serviceName : null,
    ...(deps.telemetryStatus ? { providers: deps.telemetryStatus({}) } : {}),
    ...(testAccess ? { canSendTestError: testAccess.allowed } : {}),
  };
}
