import type { RuntimeAgentDef, RuntimeEnv } from '@jini-ai/core/contracts/agents';
import { DEFAULT_MODEL_OPTION } from '../../models.js';
import type { DetectedAgent } from '../../types.js';

export interface ExternalDriverOptions {
  /** Trusted host config only. The host environment must also enable JINI_EXTERNAL_DRIVER. */
  allowExternalDriver?: boolean | undefined;
  isPackaged?: boolean | undefined;
  externalDriverTimeoutMs?: number | undefined;
}

export class ExternalDriverDisabledError extends Error {
  readonly code = 'EXTERNAL_DRIVER_DISABLED';
  constructor() {
    super('External driver requires an opted-in, unpackaged test host.');
    this.name = 'ExternalDriverDisabledError';
  }
}

function packagedHost(env: RuntimeEnv): boolean {
  return env.NODE_ENV === 'production' || env.JINI_PACKAGED === '1' || 'pkg' in process
    || (Boolean(process.versions.electron) && !('defaultApp' in process && process.defaultApp === true));
}

export function driverEnabled(env: RuntimeEnv, options: ExternalDriverOptions, processEnv: RuntimeEnv): boolean {
  if (options.allowExternalDriver !== true || env.JINI_EXTERNAL_DRIVER !== '1') return false;
  if (options.isPackaged || packagedHost(env) || packagedHost(processEnv)) throw new ExternalDriverDisabledError();
  return true;
}

// Deliberately absent from AGENT_DEFS, including when another host opts in.
export function driverDefinition(): RuntimeAgentDef {
  return {
    id: 'external-driver', name: 'External driver (test only)', bin: '', versionArgs: [],
    fallbackModels: [DEFAULT_MODEL_OPTION], streamFormat: 'plain', imageDelivery: 'unsupported',
    supportsNativeToolAccess: true, mcpIsolation: 'no-client', externalMcpInjection: 'external-driver',
    buildArgs: () => { throw new ExternalDriverDisabledError(); },
  };
}

export function driverInventory({ agentIds }: { agentIds?: readonly string[] }): DetectedAgent[] {
  if (agentIds && !agentIds.includes('external-driver')) return [];
  const { buildArgs: _build, fallbackModels: models, ...info } = driverDefinition();
  return [{ ...info, models, modelsSource: 'fallback', available: true, authStatus: 'ok' }];
}
