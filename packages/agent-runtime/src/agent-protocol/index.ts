/** @module agent-protocol
 * ACP and pi RPC subprocess protocol adapters, sharing a JSON-line-stream
 * transport from core/. External daemon code imports only from this barrel.
 */
export { createJsonLineStream } from './core/json-line-stream.js';
export {
  type AcpMcpServerInput,
  type AcpPermissionDecision,
  type AcpPermissionHandler,
  type AcpPermissionOption,
  type AcpPermissionRequest,
  type AcpSessionController,
  type ModelOption,
  type AttachAcpSessionOptions,
  type AccountFailure,
  type AccountFailureClassifier,
  buildAcpSessionNewParams,
  normalizeModels,
  detectAcpModels,
  attachAcpSession,
  noopAccountFailureClassifier,
} from './acp/index.js';
export {
  mapPiRpcEvent,
  attachPiRpcSession,
  parsePiModels,
  type PiRpcSession,
  type PiRpcSessionOptions,
} from './pi-rpc/index.js';
