import type { AcpModelProbe } from '@jini-ai/core/contracts/agents';
import { detectAcpModels as probeNativeModels, detectAcpModelMetadata } from './agent-protocol/acp/models.js';

/** Native adapter selected once by each host composition; used by scoped discovery. */
export const nativeAcpModelProbe: AcpModelProbe = {
  detectModels: (required, optional = {}) => probeNativeModels(required, optional),
  detectMetadata: (required, optional = {}) => detectAcpModelMetadata(required, optional),
};
