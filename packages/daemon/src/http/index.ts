/** Daemon route packs; generic transport primitives live in @jini-ai/http-kit. */
export { messageRelayRoutes, MESSAGE_RELAY_CLAIM_PATH, type MessageRelayHttpDeps } from './message-relay.js';
export { runToolRefreshRoutes, RUN_FEDERATED_TOOLS_PATH, type RunToolRefreshHttpDeps } from './run-tool-refresh.js';
export type {
  ResolveWorkspaceRootOptions,
  WorkspaceRootRequest,
  WorkspaceRootResolver,
} from './workspace-root.js';
export { denyAllWorkspaceRoots, resolveWorkspaceRoot, WorkspaceRootDeniedError } from './workspace-root.js';
export type { ActiveContextDeps, ActiveContextResource } from './active-context.js';
export {
  ACTIVE_CONTEXT_TTL_MS,
  getActiveRoute,
  activeContextRoutes,
  setActiveRoute,
} from './active-context.js';
export type { RunActiveContextAnswer, RunActiveContextStore, RunActiveScreen } from './run-active-context.js';
export { createRunActiveContextStore } from './run-active-context.js';
export type {
  CatalogueEntry,
  HostEditor,
  HostEditorsResponse,
  HostToolLaunchPlan,
  HostToolProbeEnv,
  LaunchHostToolResult,
  Platform,
  RealPlatform,
} from './host-tools.js';
export {
  applicableForPlatform,
  CATALOGUE,
  currentPlatform,
  defaultProbeEnv,
  hostEditorsRoute,
  launchHostTool,
  listAvailableEditors,
  pathDirs,
  probeCommandOnPath,
  probeMacBundle,
  hostToolsRoutes,
  resolveEntry,
  resolveHostToolLaunchPlan,
} from './host-tools.js';
export type {
  DaemonShutdownResponse,
  DaemonStatusDeps,
  DaemonStatusResponse,
} from './daemon-status.js';
export { daemonShutdownRoute, daemonStatusRoute, daemonStatusRoutes } from './daemon-status.js';
export type {
  RunCancelResponse,
  RunCreateRequest,
  RunHttpDeps,
  RunInternalErrorContext,
  RunAuthDecision,
  RunListRequest,
  RunListResponse,
  RunStartContext,
  RunMessageRequest,
  RunMessageResponse,
  RunStartHandler,
  RunStartResponse,
  RunStatusResponse,
} from './runs.js';
export {
  RUN_EVENTS_ROUTE_PATH,
  RUN_MEDIA_ROUTE_PATH,
  runCancelRoute,
  runListRoute,
  RUN_LIST_MAX_LIMIT,
  runMessageRoute,
  RUN_MESSAGE_MAX_CHARS,
  runRoutes,
  runStartRoute,
  runStatusRoute,
} from './runs.js';
export { JINI_ROUTE_MANIFEST, manifestRoutesForFamilies, routeFamilyManifest } from './route-manifest.js';
export type { RouteRegistration } from './route-manifest.js';
export type { DaemonRouteHost } from './route-host.js';
export type { AgentListResponse, AgentModelSummary, AgentsHttpDeps, AgentSummary } from './agents.js';
export { agentListRoute, agentRescanRoute, agentRoutes } from './agents.js';
export type {
  MemoryChangeEmitter,
  MemoryConfigResponse,
  MemoryDeleteEntryResponse,
  MemoryEntryInput,
  MemoryEntryResponse,
  MemoryExtractionLog,
  MemoryExtractionsResponse,
  MemoryHttpDeps,
  MemoryInternalErrorContext,
  MemoryRouteDeps,
  MemoryIndexResponse,
  MemoryNoteEntry,
  MemoryNoteEntrySummary,
  MemoryNoteStore,
  MemoryNoteStoreOptions,
  MemoryOverviewResponse,
  MemoryRemovedResponse,
  MemoryTreeNode,
  MemoryTreeNodePatch,
  MemoryTreeResponse,
  MemoryUpdateTreeNodeResponse,
  MemoryVerificationsResponse,
  MemoryVerifyLog,
} from './memory.js';
export {
  memoryClearExtractionsRoute,
  memoryClearVerificationsRoute,
  memoryCreateEntryRoute,
  memoryDeleteEntryRoute,
  memoryListExtractionsRoute,
  memoryListVerificationsRoute,
  memoryOverviewRoute,
  memoryReadEntryRoute,
  memoryRemoveExtractionRoute,
  memoryRemoveVerificationRoute,
  memoryTreeRoute,
  memoryUpdateEntryRoute,
  memoryUpdateTreeNodeRoute,
  memoryWriteConfigRoute,
  memoryWriteIndexRoute,
  memoryRoutes,
} from './memory.js';
export type {
  RoutineDeleteResponse,
  RoutineHttpDeps,
  RoutineListResponse,
  RoutineResponse,
  RoutineRunNowResponse,
  RoutineRunsResponse,
  RoutineScheduler,
} from './routines.js';
export {
  routineRoutes,
  createRoutineOccurrencesRoute,
  routineOccurrencesRoute,
  createRoutineListRoute, createRoutineCreateRoute, createRoutineGetRoute, createRoutineUpdateRoute,
  createRoutineDeleteRoute, createRoutineRunNowRoute, createRoutineRunsRoute,
  createRoutinePauseRoute, createRoutineResumeRoute, createRoutineHandlersRoute, createRoutineCancelRunRoute,
  routinePauseRoute, routineResumeRoute, routineHandlersRoute, routineCancelRunRoute,
  routineCreateRoute,
  routineDeleteRoute,
  routineGetRoute,
  routineListRoute,
  routineRunNowRoute,
  routineRunsListRoute,
  routineUpdateRoute,
} from './routines.js';
export type {
  CreateDaemonDbToolRegistrationsOptions,
  DaemonDbHttpDeps,
  DaemonDbInternalErrorContext,
  DaemonDbOperations,
  DaemonDbStatusReport,
  DaemonDbTableInfo,
  DaemonDbToolRegistrations,
  DaemonDbVacuumResult,
  DbIntegrityIssue,
  DbIntegrityIssueKind,
  DbIntegrityReport,
} from './db-ops.js';
export {
  createDaemonDbToolRegistrations,
  daemonDbInspectRoute,
  daemonDbVacuumRoute,
  daemonDbVerifyRoute,
  DB_INSPECT_TOOL_ID,
  DB_VACUUM_TOOL_ID,
  DB_VERIFY_TOOL_ID,
  denyAllDaemonDbPolicy,
  daemonDbRoutes,
} from './db-ops.js';
export type {
  ToolCatalogEntry,
  ToolCatalogDescribeOptions,
  ToolCatalogHttpDeps,
  ScopedToolCatalogHttpDeps,
  UnscopedToolCatalogHttpDeps,
  ToolCatalogQuery,
  ToolCatalogSearchHit,
} from './tool-catalog.js';
export {
  toolCatalogRoutes,
  toolCatalogDescribeRoute,
  toolCatalogDescribeBatchRoute,
  toolCatalogSearchRoute,
} from './tool-catalog.js';
export type {
  ComponentCatalogEntry,
  ComponentCatalogHttpDeps,
  ComponentCatalogQuery,
  ComponentCatalogSearchHit,
} from './component-catalog.js';
export {
  componentCatalogRoutes,
  componentCatalogDescribeRoute,
  componentCatalogSearchRoute,
} from './component-catalog.js';
export type {
  DelegatedToolExecuteRequest,
  DelegatedToolExecuteResponse,
  DelegatedToolsHttpDeps,
  DelegatedToolsInternalErrorContext,
} from './delegated-tools.js';
export {
  delegatedToolExecuteRoute,
  delegatedToolRoutes,
} from './delegated-tools.js';
export type { FamilySelector, ToolFamilyDescription, ToolFamilyPort } from '../core/tool-family.js';
export { createPrefixToolFamilyPort } from '../core/tool-family.js';
export type {
  RemoteRunEventHttpDeps,
  RemoteRunEventResponse,
  RemoteToolBridgeTokenConfig,
  RemoteToolResultRequest,
  RemoteToolUseRequest,
} from './remote-run-events.js';
export {
  remoteRunEventRoutes,
  remoteToolBridgeTokenGate,
  remoteToolResultRoute,
  remoteToolUseRoute,
} from './remote-run-events.js';
export type {
  FrontendSessionAttachedEvent,
  FrontendSessionErrorEvent,
  FrontendSessionInvocationEvent,
  FrontendSessionResponseBody,
  FrontendSessionResponseRequest,
  FrontendSessionStreamEvent,
  FrontendSessionTimer,
  FrontendSessionsHttpDeps,
} from './frontend-sessions.js';
export {
  FRONTEND_SESSION_HEADERS,
  FRONTEND_SESSION_RESPONSE_ROUTE_PATH,
  FRONTEND_SESSION_STREAM_ROUTE_PATH,
  frontendSessionResponseRoute,
  frontendSessionRoutes,
  parseCapabilityQuery,
} from './frontend-sessions.js';
export { createFrontendControl } from './frontend-control.js';
export type { LostFrontendBindingMessages, LostFrontendBindings } from './lost-frontend-binding.js';
export { createLostFrontendBindings, FrontendDisconnectedError } from './lost-frontend-binding.js';
export type {
  CreateFrontendControlOptions,
  FrontendBindErrorContext,
  FrontendControl,
} from './frontend-control.js';
export type {
  TerminalActionResponse,
  TerminalCreateRequest,
  TerminalListResponse,
  TerminalsHttpDeps,
  TerminalsInternalErrorContext,
} from './terminals.js';
export {
  terminalCreateRoute,
  terminalDeleteRoute,
  terminalKillRoute,
  terminalListRoute,
  terminalResizeRoute,
  terminalRoutes,
  terminalStdinRoute,
} from './terminals.js';
export type { ModelProxyHttpDeps, ModelProxyInternalErrorContext, ProxyToolExecutor } from './model-proxy.js';
export { modelProxyRoutes } from './model-proxy.js';
export type { HealthHttpDeps, HealthReadinessResult, LivenessResponse, ReadinessResponse, VersionResponse } from './health.js';
export {
  apiHealthRoute,
  apiReadyRoute,
  apiVersionInfoRoute,
  healthRoute,
  readyRoute,
  healthRoutes,
  versionInfoRoute,
} from './health.js';
export type {
  AuthCredentials,
  AuthProvider,
  AuthSession,
  AuthUser,
  ConnectorsAuthSessionResponse,
  ConnectorsAuthUserResponse,
  ConnectorsAuthVerifyResponse,
  ConnectorsDbQueryResponse,
  ConnectorsDbRecordResponse,
  ConnectorsHttpDeps,
  ConnectorsInternalErrorContext,
  ConnectorsOkResponse,
  ConnectorsStorageGetResponse,
  ConnectorsStorageListResponse,
  ConnectorsStorageMetaResponse,
  DbProvider,
  DbQuery,
  DbRecord,
  RealtimeProvider,
  StorageObjectMeta,
  StorageProvider,
  StoragePutOptions,
} from './connectors.js';
export {
  connectorsAuthSessionRoute,
  connectorsAuthSignInRoute,
  connectorsAuthSignOutRoute,
  connectorsAuthSignUpRoute,
  connectorsDbDeleteRoute,
  connectorsDbGetRoute,
  connectorsDbInsertRoute,
  connectorsDbQueryRoute,
  connectorsDbUpdateRoute,
  connectorsRealtimePublishRoute,
  connectorsStorageDeleteRoute,
  connectorsStorageGetRoute,
  connectorsStorageListRoute,
  connectorsStoragePutRoute,
  connectorsRoutes,
} from './connectors.js';
export type {
  ResearchProvider,
  ResearchSearchRequest,
  ResearchHttpDeps,
  ResearchInternalErrorContext,
  ResearchProviderCredentials,
  ResearchWebSearch,
  ResearchSearchResponse,
  ResearchSource,
} from './research.js';
export { createResearchSearchRoute, researchRoutes, researchSearchRoute } from './research.js';
export type {
  MediaGenerateResponse,
  MediaHttpDeps,
  MediaInternalErrorContext,
  MediaTaskDeleteResponse,
  MediaTaskListResponse,
  MediaTaskResponse,
} from './media.js';
export { generatedMediaOwnerRef, readGeneratedMedia } from './generated-media.js';
export {
  mediaGenerateRoute,
  mediaTaskDeleteRoute,
  mediaTaskGetRoute,
  mediaTaskListRoute,
  mediaRoutes,
} from './media.js';
export type { AttachmentRejectionReason } from './attachment-types.js';
export type { StoredAttachment, PendingAttachmentSummary, FrontendHookInput } from '@jini-ai/core/contracts/site/daemon-http';
export type { AttachmentsHttpDeps, AttachmentsInternalErrorContext, AttachmentUploadResponse } from './attachments.js';
export type { CreateDiskAttachmentStoreOptions } from './attachment-store-types.js';
export type { ObservedAttachmentIdentity, RecordedAttachmentIdentity } from './attachment-records.js';
export { ATTACHMENTS_ROUTE_PATH, handleAttachmentCleanup, handleAttachmentUpload, sanitizeAttachmentName } from './attachments.js';
export { AttachmentRejectedError } from './attachment-types.js';
export { createDiskAttachmentStore } from './disk-attachment-store.js';
export { readResolvedAttachmentBytes } from "./attachment-file.js";
export { detectAttachmentKind } from './attachment-signatures.js';
export { isUnchangedAttachment } from './attachment-records.js';
export { stageAttachmentClaim } from './attachment-staging.js';
export { writeBoundedAttachmentBody } from './attachment-body.js';
export { attachmentCleanupRoutes, attachmentUploadRoutes } from './attachment-routes.js';
export type { ChatPaneOwnerIdFor, ChatPaneRouteLists, ChatPaneRoutesDeps } from './chat-pane-routes.js';
export { chatPaneRoutes } from './chat-pane-routes.js';
export type { RunWithToolContext } from './tool-execution-stream.js';
export type {
  AuthorizeToolRun,
  ToolExecutionRoutesOptional,
  ToolExecutionRoutesRequired,
  ToolRunAuthorization,
  ToolRunVerdict,
} from './tool-execution-routes.js';
export {
  DEFAULT_TOOL_EXEC_MAX_BODY_BYTES,
  TOOL_CATALOG_ROUTE_PATH,
  TOOL_EXECUTIONS_ROUTE_PATH,
  toolExecutionRoutes,
} from './tool-execution-routes.js';
export type { ToolExecutionCallerRefusal } from './tool-execution-caller.js';
export { DEFAULT_TOOL_EXEC_TOKEN_ENV_VAR, toolExecutionCallerRefusal } from './tool-execution-caller.js';
export type { AttachmentLookup, AttachmentLookupRequest, AttachmentLookupRoutesRequired } from './attachment-lookup-routes.js';
export { ATTACHMENT_LOOKUP_ROUTE_PATH, attachmentLookupRoutes } from './attachment-lookup-routes.js';
export type { RemoteAttachmentLookupOptional, RemoteAttachmentLookupRequired } from '../remote-attachment-lookup.js';
export { createRemoteAttachmentLookup } from '../remote-attachment-lookup.js';

export { createResearchProviderEntry } from './research-entry.js';
export { createTavilyResearchProvider, createTavilyWebSearchEntry } from './research-tavily.adapter.js';
export { createFrontendGuestScope } from './frontend-guest-scope.js';
export { restoreSurface } from './surface-restoration.js';
export type { SurfaceHttpResult } from './surface-restoration.js';
export { frontendRequestRoutes } from './frontend-request-route.js';
export type { FrontendRequestRoutesRequired } from './frontend-request-route.js';
export { deliverSurfaceCallback, InvalidSurfaceCallbackBackoffError, isSurfaceCallbackPermitted, type SurfaceCallbackInput, type SurfaceCallbackOptions } from './surface-callback.js';
export {
  executeSurfaceRedemption, isTypedSurfaceAnswer, parseSurfaceCallbackRequest, surfaceCallbackExchangeId, surfaceCallbackRefusalBody,
  surfaceNotPendingBody, surfaceRedemptionReply, SURFACE_TYPED_ANSWER_REFUSAL, SurfaceReplyRefusal, readSurfacePrincipalId, surfaceReplyOnError, surfaceReplyResponse, unauthenticatedReply, type SurfaceCallbackReply, type SurfaceCallbackRequest,
} from './surface-callback-request.js';
export { a2uiActionsRoutes, a2uiNotPendingBody, answerA2uiAction, deliverA2uiAction, readA2uiAction, type A2uiActionsRouteDeps, type ReadA2uiActionResult } from './a2ui-actions.js';
export { answerSurfaceCallback, surfaceCallbackRoutes, type SurfaceCallbackHttpRequest, type SurfaceCallbackRouteDeps } from './surface-callback-route.js';
export {
  AGENT_PLUGIN_PREFLIGHT_ROUTE_PATH, agentPluginPreflightRoute, parseAgentPluginPreflightBody,
  type AgentPluginPreflightCommitResponse, type AgentPluginPreflightInput, type AgentPluginPreflightOfferResponse, type AgentPluginPreflightPrefix,
  type AgentPluginPreflightPrepared, type AgentPluginPreflightResponse, type AgentPluginPreflightRouteDeps, type AgentPluginPreflightRouteSpec,
} from './agent-plugin-preflight.js';

export { readChatAttachmentForOwner, chatAttachmentSidecarFileName, type AttachmentReadPorts } from './attachment-owner-read.js';

export { resolveContainedAttachmentPath, isChatAttachmentSidecarShape } from './attachment-sidecar.js';

export type { RunCancellationService } from './cancel-owned-runs.js';

export { cancelRunsOwnedBy } from './cancel-owned-runs.js';
export { createRoutineToolRegistrations, type RoutineToolBinding } from './routine-tools.js';
export * from './host-tool-session-routes.js';

export { createAgentHarnessByokTurn, type AgentHarnessByokOptions, type AgentHarnessByokRequest } from './agent-harness-byok.js';
export { apiKeyRoutes } from './api-keys.js';
