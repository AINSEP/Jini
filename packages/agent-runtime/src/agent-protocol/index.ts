/** @module agent-protocol
 * ACP and pi RPC subprocess protocol adapters, sharing a JSON-line-stream
 * transport from core/. External daemon code imports only from this barrel.
 */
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
  attachAcpSession,
} from './acp/index.js';
export {
  attachPiRpcSession,
  type PiRpcSession,
  type PiRpcSessionOptions,
} from './pi-rpc/index.js';

export { parsePiModels } from './pi-rpc/models.js';
