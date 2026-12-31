/**
 * @jini-ai/agentic — the framework-free half of agent control.
 *
 * Everything an outside caller needs to drive a Jini frontend, with no React, no DOM, and no
 * transport: the two shipped manifests, the `data-agent-*` markup
 * convention (from `@jini-ai/core/agent-handles`), and the refusals that must hold everywhere.
 *
 * Framework bindings (`@jini-ai/chat-react`, via `@jini-ai/agentic/dom`'s `createDomPageDriver`, and
 * any Vue/Svelte sibling) import from here and add only the wiring their framework needs.
 * Server-side hosts (an HTTP route table, an MCP stdio server) import the same manifests, so the
 * two can never drift apart.
 *
 * What is deliberately NOT here: how an action reaches a page. That is a transport concern —
 * same-document in a real site like a CMS, `postMessage` when a host embeds an untrusted
 * preview in a sandboxed frame. The verbs are identical either way. Also not here: any product's
 * OWN capabilities (`@jini-ai/chat-core`'s `chat.*` verbs stay in chat-core, which depends on this
 * package for the vocabulary rather than the other way around).
 */
export type { PageDriver, FindElementsFilter, PageSummary, PageScrollInput, PageKeyInput, PageWaitInput, PageWaitStatus } from './page-driver.js';

export {
  executePageCapability,
  projectElementState,
  type FindElementsResult,
} from './page-executor.js';

export { NAVIGATION_CAPABILITIES, PAGE_CAPABILITIES, pageCapabilitiesForDriver } from './page-capabilities.js';
export {
  createNavigationTools,
  type NavigationErrorCode,
  type NavigationOpenResult,
  type NavigationPage,
  type NavigationPorts,
  type NavigationTarget,
  type NavigationTools,
  type PageContext,
} from './navigation-tools.js';
export {
  createRouteNavigationTools, DEFAULT_RUN_NAVIGATION_LIMIT, ROUTE_NAVIGATION_CAPABILITY,
  type AgentRouteOpenResult, type AgentRouteRefusalCode, type RouteNavigationTools,
} from './route-navigation-tools.js';
export type {
  AgentRouteAccess, AgentRouteEntry, AgentRouteExecutionOptions, AgentRouteLanding,
  AgentRouteRefusalReason, AgentRouteTablePort,
} from '@jini-ai/core/contracts/site/agentic';
export { appendNavigationTurnGuidance, NAVIGATION_TURN_GUIDANCE } from './navigation-guidance.js';
export {
  assertNavParity, createRouteLogRecorder, endsOn, noNavigation,
  type RouteLog, type RouteLogEntry, type RouteLogRecorder,
} from './navigation-eval.js';
export {
  rewrapPageNavigateError,
  withPageNavigateErrorRewrap,
  type PageNavigateRefusal,
} from './page-navigate-error.js';

export {
  findFieldFillRefusal,
  findFieldReadRefusal,
  normalizeAgentLabel,
} from './guards.js';

/**
 * Protocol adapters, named for what they derive from.
 *
 * Each is a ONE-WAY projection out of the neutral core: they import `@jini-ai/core/contracts/capabilities`, and nothing
 * imports back. That direction is the whole point — if the core ever imported an adapter, the
 * protocol we happened to build against would leak into the vocabulary and the layer would stop
 * being neutral. None of them opens a connection or touches a browser global; a framework
 * binding owns transport and host access.
 */
export {
  isValidWebMcpToolName,
  toWebMcpTool,
  toWebMcpTools,
  projectWebMcpRegistration,
  type WebMcpToolRegistration,
  type WebMcpRegisterToolOptions,
  type WebMcpUserInteraction,
  type RequestUserInteraction,
} from './webmcp.js';

export { createAnnotatedActionsScript } from './annotated-actions-script.js';
export * from './site-guide/types.js';
export { parseGuideTopics } from './site-guide/topic-schema.js';
export { createSiteGuide, SiteGuideInputError } from './site-guide/site-guide.js';
export * from './site-guide/app-map.js';
export type { GuidePointer, GuideWorkflow, GuideTopic, PublishedPageAction, PublishedPageElement, PagePublication } from '@jini-ai/core/contracts/site/agentic-core';

export { resolvePageNavigation, validatePageLink } from './page-navigation.js';
export type { AgentNavigationScreen, AgentEntityTarget, ResolvedPageEntity, PageEntityLookup } from '@jini-ai/core/contracts/site/agentic';
export type { AcknowledgePageSelection, PageNavigationInput, PageNavigationResult, PageSelectionAcknowledgement } from '@jini-ai/core/contracts/site/agentic-dom';
export * from './page-publication.js';
export * from './published-page-input.js';

export { describeFieldRefusal, describeFieldReadRefusal } from './guards.js';
export { WebMcpConfirmationRequiredError, InvalidWebMcpToolNameError } from './webmcp.js';
export { toAgUiTool, toAgUiTools, projectAgUiRegistration, createAgUiToolResult, AG_UI_TOOL_CALL_EVENTS, type AgUiRegistration } from './ag-ui.js';
export { createGenUiEncoder } from './gen-ui/index.js';
export { defaultAgenticMessages } from './messages.js';
export { runWatchedAction, type WatchBinding, type WatchedActionOutcome } from './watch-action.js';
export { matchesSavedChartWords, createSavedCharts, createSavedChartToolRegistrations, type ChartStore, type ChartChange, type ChartKey, type ChartList, type ChartMetadataPatch, type ChartMutation, type ChartWrite, type SavedChart, type VisualizationSnapshot } from './saved-charts.js';
export { createMappedChartStore, type ChartRecordMapping, type ChartRecordStore, type ChartRecordWrite } from './mapped-chart-store.js';
export { createSqliteChartStore } from './sqlite-charts.js';
