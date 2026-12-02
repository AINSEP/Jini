/**
 * @file Public barrel for `@jini-ai/agent-plugins/admin-surfaces`: plugin-owned admin surfaces
 * (sandboxed iframes) and the host-mediated action protocol. See `./README.md`.
 *
 * Explicit on purpose: only what a host composes is public. The parsers, checkers and message
 * constants behind these entry points stay internal, so they can change without a host noticing.
 */
export {
  adminSurfaceInitMessage, adminSurfaceActionResponse,
  type AdminSurfaceBootstrap, type AdminSurfaceInitMessage, type AdminSurfaceActionRequest, type AdminSurfaceActionFailure,
  type AdminSurfaceActionOutcome, type AdminSurfaceActionResponse, type AdminSurfaceOpenLinkRequest, type AdminSurfaceResizeMessage,
} from './protocol.js';
export {
  readAdminSurfaceTheme, adminSurfaceThemeMessage, ADMIN_SURFACE_THEME_TOKENS,
  type AdminSurfaceTheme, type AdminSurfaceThemeToken, type AdminSurfaceColorScheme, type AdminSurfaceThemeMessage,
} from './theme.js';
export type { AdminSurfaceActionSchema } from './action-schema.js';
export { parseAdminSurfacesFile, type AdminSurfaceCspDirective, type AdminSurfaceAction, type AdminSurfaceDescriptor } from './descriptor.js';
export { adminSurfaceFrameAttributes, createAdminSurfaceMount, createAdminSurfaceBootstrap, adminSurfaceBootstrapHeaders } from './sandbox.js';
export {
  validateAdminSurfaceMessage, readAdminSurfaceResize, ADMIN_SURFACE_MIN_HEIGHT, ADMIN_SURFACE_MAX_HEIGHT,
  type AdminSurfaceMessageEvent, type AdminSurfaceMountRecord, type AdminSurfaceMessageVerdict,
} from './host-validator.js';
// AdminSurfaceActionError stays public: a host's OWN handlers throw it to send a code the surface can show.
export { createAdminSurfaceActionDispatcher, AdminSurfaceActionError, type AdminSurfaceActionHandler } from './action-dispatcher.js';
export { defineAdminSurfaceContribution, readAdminSurfaceFile, type LoadedAdminSurface } from './contribution.js';
export {
  defineAdminSurfaceHandlerContribution, createAdminSurfaceHandlerHost,
  type AdminSurfaceHandlerContext, type AdminSurfacePluginContext, type AdminSurfaceBootstrapCall, type AdminSurfaceHandlerCall,
  type AdminSurfaceHandlerModule, type LoadedAdminSurfaceHandlers, type AdminSurfaceHostKind,
} from './surface-handlers.js';
export type { AdminSurfaceConnectionDeclaration, AdminSurfaceCapabilityDeclarations } from './capability-declarations.js';
export {
  ADMIN_SURFACE_ACTION_INTENTS, ADMIN_SURFACE_STATE_LIMITS,
  type AdminSurfaceConnectionState, type AdminSurfaceConnectionAction, type AdminSurfaceRevocationOutcome, type AdminSurfaceConnectionStatus, type AdminSurfaceSignInAttempt,
  type AdminSurfaceAuthorizationStart, type AdminSurfaceConnections, type AdminSurfaceStateValue, type AdminSurfaceState,
  type AdminSurfacePublicConfig, type AdminSurfaceForm, type AdminSurfaceForms, type AdminSurfaceCapabilities, type AdminSurfaceCapabilitiesPort,
} from './surface-capabilities.js';
export type {
  AdminSurfaceDeliveryBinding, AdminSurfaceDeliveryBindingDraft, AdminSurfaceDeliveryBindingForms, AdminSurfaceDeliveryBindings,
} from './delivery-bindings.js';
export { openAdminSurfaceLink, type AdminSurfaceOpenLinkPort, type AdminSurfaceLinkVerdict } from './external-links.js';
export { createAdminSurfaceCallbackInbox } from './callback-field-inbox.js';
/** Deprecated re-export: import these from `@jini-ai/core/contracts/site/admin-surfaces-connections`; removed at the next major. */
export type { AdminSurfaceCallbackFieldKey } from "@jini-ai/core/contracts/site/admin-surfaces-connections";

export { buildAdminSurfaceActionTools, type AdminSurfaceToolSource, type AdminSurfaceToolContext } from './action-tools.js';
export type { AdminSurfacePluginStatePersistence } from "@jini-ai/core/contracts/site/agent-plugins-admin-surfaces";
export { createAgentPluginStateStore, PLUGIN_STATE_MAX_KEYS, type AgentPluginStateScope, type AgentPluginStateStore, type AgentPluginStateSummary } from './plugin-state.js';
