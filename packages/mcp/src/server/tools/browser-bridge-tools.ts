import type { ToolDescriptor, ToolRegistration } from '@jini-ai/core';
import { toolCallText } from '@jini-ai/core/tool-call-text';
import type { FederatedMcpConnectionConfig, McpSessionPort } from '../../federation/ports.js';
import { federateSession, type FederatedRegistrationResult, type FederationDeps } from '../../federation/registrations.js';
import { isOperatorDeclaredReadOnly, strongestFederatedConfirmation } from '../../federation/trust.js';
import type { McpToolDef } from '../tool-protocol.js';
import { createToolCatalogTools, type ToolCatalogBinding, type ToolCatalogOptions } from './tool-catalog-tools.js';

type BrowserBridgeScope = { readonly runId: string; readonly principalId: string };

export interface BrowserBridgeToolsInput {
  /** Already connected by the host, which owns deadlines and teardown. */
  readonly bridge: McpSessionPort;
  readonly scope: BrowserBridgeScope;
  readonly config: FederatedMcpConnectionConfig;
  readonly deps: FederationDeps;
  readonly nativeToolIds: ReadonlySet<string>;
  /** Compose the authenticated run's normal catalog from these admitted registrations. */
  readonly bindCatalog: (input: { readonly registrations: readonly ToolRegistration[] }) => ToolCatalogBinding | Promise<ToolCatalogBinding>;
}

export interface BrowserBridgeTools {
  readonly tools: readonly [McpToolDef, McpToolDef];
  readonly registrations: readonly ToolRegistration[];
  readonly report: FederatedRegistrationResult['report'];
}

function browserConfirmation({ deps, config }: Pick<BrowserBridgeToolsInput, 'deps' | 'config'>): NonNullable<FederationDeps['hostConfirmation']> {
  return request => {
    const { remoteName, declaredAnnotations } = request;
    // A remote hint cannot promote a browser action into the no-confirmation read set.
    const readOnly = isOperatorDeclaredReadOnly({ remoteName, annotations: declaredAnnotations, readList: config.readOnlyRemoteNames });
    return strongestFederatedConfirmation({
      required: readOnly ? 'none' : 'confirm',
      host: deps.hostConfirmation?.(request) ?? 'none',
    });
  };
}

function scopeRegistration({ registration, scope }: { registration: ToolRegistration; scope: BrowserBridgeScope }): ToolRegistration {
  const { runId, principalId } = scope;
  return {
    ...registration,
    policy: { authorize: (request) => {
      if (request.run.id !== runId || request.principal.id !== principalId) return 'deny';
      return registration.policy.authorize(request);
    } },
  };
}

function gatewayInstruction({ descriptor }: { descriptor: ToolDescriptor }): string {
  return toolCallText({ toolId: descriptor.id }, { readOnly: descriptor.readOnly === true });
}

/**
 * Bind one reviewed browser session to the existing discovery tools and delegated executor.
 * Compose a new run binding for a different session so old tool ids never target the new browser.
 */
export async function bindBrowserBridgeTools(
  input: BrowserBridgeToolsInput,
  options: Omit<ToolCatalogOptions, 'executeInstruction'> = {},
): Promise<BrowserBridgeTools> {
  const { bridge, config, deps, nativeToolIds, scope, bindCatalog } = input;
  const { registrations: admitted, report } = await federateSession({
    session: bridge, config, nativeToolIds,
    deps: { ...deps, hostConfirmation: browserConfirmation({ deps, config }) },
  });
  const registrations = admitted.map(registration => scopeRegistration({ registration, scope }));
  const binding = await bindCatalog({ registrations });
  return { registrations, report, tools: createToolCatalogTools(binding, { ...options, executeInstruction: gatewayInstruction }) };
}
