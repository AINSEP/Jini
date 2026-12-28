/**
 * @module @jini-ai/http-kit
 * JSON-route transport: parsing/serialization, same-origin guards, Express mounting and pack
 * registration. Capability-owned HTTP entries own domain route packs; core stays framework-free.
 * pack-http.ts mounts the same composed app-services supplied to CLI, skipping packs without HTTP.
 * Post-hoc external CLI tool events cannot serve as pre-execution authorization; a controlled
 * agent protocol is required for that gate. Unknown API error codes default conservatively to 500.
 * Hand-mounted legacy error helpers retain their public surface for patch-sync fidelity; response.ts
 * owns sending. See the capability owners for raw-stream uploads, bodyless cleanup, attachment
 * rejection mapping and host-owned claim/cleanup lifecycle rather than duplicating those rules here.
 */
export type { JsonRouteSpec, JsonRoutePorts, RawRouteSpec, RouteMountOptions, RouteRequestOptIns, RouteDepsSource } from './types.js';
export { defineJsonRoute, mountJsonRoute } from './adapter.js';
export { defineRawRoute, mountRawRoute } from './raw-route.js';
export { defineCloseLiveChatRoute } from './live-chat-route.js';
export type { CloseLiveChatDeps, CloseLiveChatRequest, CloseLiveChatResult, CloseLiveChats } from './live-chat-route.js';
export type { RouteInternalErrorContext } from './internal-error.js';
export { reportRouteInternalError } from './internal-error.js';
export { createExpressErrorResponder } from './error-responder.js';
export { asyncRoute, type AsyncRouteHandler, type AsyncRouteRequestHandler } from './async-route.js';
export { createReporterRouteInternalError } from './reporter-internal-error.js';
export type { InstallRouteRegistrationGuardOptions, RouteRegistration } from './route-registration-guard.js';
export {
  getRouteRegistrationInventory,
  guardedRouteKey,
  installRouteRegistrationGuard,
  recordRouteRegistrations,
} from './route-registration-guard.js';
export { createSseChannel, requestedAfterCursor, sendRawApiError } from './sse.js';
export { createCompatApiError, createCompatApiErrorResponse } from './compat.js';
export { passesSameOriginGuard } from './origin.js';
export { mountPackHttp } from './pack-http.js';
export type {
  ApiBearerAuthMiddlewareDeps,
  ApiOriginGuardMiddlewareDeps,
  StrictBearerTokenDeps,
} from './api-security-middleware.js';
export {
  PROXY_FORWARDING_HEADERS,
  registerApiBearerAuthMiddleware,
  registerApiOriginGuardMiddleware,
  requireStrictBearerToken,
  timingSafeTokenMatch,
} from './api-security-middleware.js';
export {
  localOriginFromHeader,
  normalizeLocalAuthority,
  requireLocalDaemonRequest,
  validateLocalDaemonRequest,
} from './local-daemon-request.js';
export * from './rate-limit.js';
export * from './middleware.js';
export * from './observability.js';

// Generic request/response and origin primitives used by capability-owned route packs.
export { rawInput } from './request.js';
export * from './response.js';
export * from './trust-proxy.js';

export { createBrowserObservabilityHandler, registerBrowserObservabilityRoute, type BrowserErrorReceipt } from './browser-observability.js';
