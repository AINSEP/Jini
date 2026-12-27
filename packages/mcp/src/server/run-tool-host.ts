/** The run MCP surface shared by stdio children and in-process HTTP listeners. No process defaults. */
import { withoutUndefined } from '@jini-ai/core/records';
import { MAX_STARTUP_TOOL_DESCRIPTOR_BATCH } from '@jini-ai/core/tool-exposure';
import type { StartupTrace } from '@jini-ai/core/contracts/runtime';
import { createCheckMessagesTool, messageRelayInstructions, type McpMessageRelay } from './message-relay.js';
import { createLoopbackFetch } from './loopback-fetch.js';
import { pollRunFederatedIds, type FederatedIdsSource } from './federation-refresh.js';
import type { ToolDescriptor } from '@jini-ai/core';
import type { FederationRuntime } from '../federation/runtime.js';
import type { McpDelegatedToolsOptions, McpToolServerRequiredArgs, McpToolServerOptions } from './tool-server.js';
import type { McpToolDef, ToolPublication } from './tool-protocol.js';
import { waitTool } from './tools/wait.js';
import { cancelRunTool, getActiveContextTool, getRunTool, listAgentsTool, startRunTool } from './tools/run-tools.js';
import { describeToolTool, fetchStartupToolDescriptors, TOOL_CATALOG_TOOLS } from './tools/tool-catalog-tools.js';
import { COMPONENT_CATALOG_TOOLS } from './tools/component-catalog-tools.js';
import { createExecuteDelegatedToolTool, createExecuteReadonlyDelegatedToolTool } from './tools/delegated-tool.js';
import { activeContextResource } from './resources/active-resource.js';
import { createSiteGuideResource } from './resources/site-guide-resource.js';

const SERVER_NAME = 'jini-mcp';
const SERVER_VERSION = '0.0.0';
const INSTRUCTIONS =
  'Tools proxying this host\'s Jini daemon over loopback HTTP, scoped to the run that spawned this MCP server process. ' +
  'Use execute_delegated_tool to invoke a Jini-registered tool (never an agent-vendor-specific tool name) against that run — ' +
  'Registered operation calls use the daemon\'s deny-by-default ToolExecutor gate; ' +
  'MCP-local names use their existing validated handlers. ' +
  'Concrete operation tools accept their own arguments directly. describe_tool publishes a concrete definition; ' +
  'refresh tools/list when supported, or use the delegated gateways as the compatibility fallback. ' +
  'When the host provides site_guide, consult jini://site-guide or call site_guide with operation overview ' +
  'through execute_readonly_delegated_tool; follow with explain for the relevant topic ids. ' +
  'If the host does not provide site_guide, report that availability gap. ' +
  'Use host tools first. When using a browser or page with an advertised batch tool, use that tool (page.batch for frontend page controls). ' +
  'When steps are known up front, send them as one batch; break out only to look at a result before branching. ' +
  'For saved oversized tool results, call read_tool_result with the resultId and follow nextOffset. ' +
  'For attachments, use the host attachment/image tool first or a native Read/image tool on the supplied path. ' +
  'Between background job polls, honor poll_after_seconds with wait_for({seconds: <interval up to 60>}); repeat for longer intervals. ' +
  'A provider wait tool is optional: describe its live schema before calling it.';

export interface RunToolHostInput {
  readonly runId: string;
  readonly resolveBaseUrl: () => Promise<string> | string;
}
export interface RunToolHostOptions {
  readonly deleteApproval?: NonNullable<McpToolServerOptions['deleteApproval']>;
  /** Omit search_components/describe_component when the host has no component catalog.
   * Route availability is opt-in, so an unconfigured host never advertises those calls. */
  readonly componentCatalog?: boolean;
  /** This host serves GET /api/active scoped to the authenticated callback run. */
  readonly activeContext?: boolean;
  /** This host serves the start, status and cancel routes for this caller. */
  readonly runManagement?: boolean;
  /** This host serves the agent list route for this caller. */
  readonly agentList?: boolean;
  readonly credential?: string;
  readonly startupToolIds?: readonly string[];
  /** After a host-initiated reload, pass the full runtime.reports() snapshot to refresh.
   * The signal ends this subscription when the client disconnects. */
  readonly subscribeFederation?: (refresh: (reports: ReturnType<FederationRuntime['reports']>) => Promise<void>, signal: AbortSignal) => void;
  /** This host mounts the daemon's run-tool refresh route, so servers connected mid-run can reach
   * this client. Needs `credential`; ignored when `subscribeFederation` supplies the updates. */
  readonly federationRefresh?: boolean;
  /** Enable one authenticated request when the callback host advertises the batch route. */
  readonly batchToolDescriptors?: boolean;
  readonly startupTrace?: StartupTrace;
  readonly diagnosticToolIds?: readonly string[];
  /** A nonce is supplied only when the host has mounted the claim route for this run. */
  readonly messageRelayNonce?: string;
  readonly delegatedToolTimeoutMs?: number;
  readonly delegatedResultMarkers?: boolean;
  readonly generateToolUseId?: (required: Record<string, never>) => string;
  readonly fetchImpl?: typeof fetch;
  /** Optional decorator when fetchImpl is raw. Already observed host transports need no decorator. */
  readonly trackFetch?: (fetch: typeof globalThis.fetch) => typeof globalThis.fetch;
}
export interface RunToolHost {
  readonly required: McpToolServerRequiredArgs;
  readonly options: McpToolServerOptions;
}

/** Assemble one run's authenticated gateways, publication, resources, paging and relay.
 * @param input - Trusted run identity and explicit daemon URL resolver.
 * @param options - Explicit callback credential, launch metadata and optional I/O seams.
 * @returns Transport-neutral arguments for the existing MCP host.
 * @throws Invalid relay nonce or existing authenticated descriptor resolution errors.
 * @complexity O(n + s) time/space and n sequential bounded GETs for n unique startup IDs and s schema bytes.
 * Hosts advertising the batch route use one bounded POST instead.
 */
export async function assembleRunToolHost(input: RunToolHostInput, options: RunToolHostOptions = {}): Promise<RunToolHost> {
  const { runId } = input;
  let resolved: Promise<string> | undefined;
  // Startup discovery and subsequent execution must use the same resolved daemon.
  const resolveBaseUrl = () => resolved ??= Promise.resolve().then(input.resolveBaseUrl);
  // Drops `undefined` values so an absent dependency leaves no key at all — required under
  // `exactOptionalPropertyTypes`, and it keeps built option objects byte-identical to the
  // pre-injection shape when nothing is overridden.
  const delegatedGatewayOptions = withoutUndefined({ source: { generateToolUseId: options.generateToolUseId,
    delegatedToolTimeoutMs: options.delegatedToolTimeoutMs, delegatedResultMarkers: options.delegatedResultMarkers } });
  const messageRelay = relayForRun({ runId, nonce: options.messageRelayNonce });
  const required: McpToolServerRequiredArgs = { name: SERVER_NAME, version: SERVER_VERSION, resolveBaseUrl,
    tools: [...buildTools({ runId, delegatedGatewayOptions, options }), ...(messageRelay ? [createCheckMessagesTool(messageRelay)] : [])] };
  // Absent credential => no authHeaders, preserving unauthenticated loopback hosts.
  // Both HTTP and stdio may wait for approval longer than global fetch's five-minute header deadline.
  const send = options.fetchImpl ?? createLoopbackFetch();
  const fetchImpl = options.trackFetch?.(send) ?? send;
  const serverOptions: McpToolServerOptions = {
    resources: [...(options.activeContext ? [activeContextResource] : []), createSiteGuideResource({ runId }, delegatedGatewayOptions)],
    instructions: INSTRUCTIONS, resultPaging: true,
    ...withoutUndefined({ source: { authHeaders: options.credential ? { Authorization: `Bearer ${options.credential}` } : undefined,
      fetchImpl, deleteApproval: options.deleteApproval, diagnosticToolIds: options.diagnosticToolIds, startupTrace: options.startupTrace } }),
    ...(messageRelay ? { messageRelay, instructions: `${INSTRUCTIONS} ${messageRelayInstructions(messageRelay)}` } : {}),
  };
  const initialTools = await measureStartupTools({ toolIds: options.startupToolIds ?? [], resolveBaseUrl, serverOptions }, {
    batch: options.batchToolDescriptors,
  });
  const subscription = federationSubscription({ options, resolveBaseUrl, serverOptions });
  return { required, options: { ...serverOptions, delegatedTools: { runId, ...delegatedGatewayOptions, initialTools, ...subscription } } };
}

function admittedToolIds(reports: ReturnType<FederationRuntime['reports']>) {
  return reports.flatMap(({ report }) => report.admitted.map(tool => tool.toolId));
}

/** The host's own reload signal wins; otherwise a credentialed child asks the daemon. */
function federatedIdsSource({ options, resolveBaseUrl, serverOptions }: Omit<StartupToolsInput, 'toolIds'> & {
  options: RunToolHostOptions;
}): FederatedIdsSource | undefined {
  const { subscribeFederation, federationRefresh } = options;
  if (subscribeFederation) return (refresh, signal) => subscribeFederation(async reports => {
    await refresh(admittedToolIds(reports));
  }, signal);
  const headers = serverOptions.authHeaders;
  if (federationRefresh !== true || headers === undefined) return undefined;
  return pollRunFederatedIds({ resolveBaseUrl, headers, fetchImpl: serverOptions.fetchImpl ?? fetch });
}

// Only the admitted IDs cross into discovery. Resolve their contracts with the same
// credentials and routes as startup, never from a remote server's announcement.
function federationSubscription({ options, resolveBaseUrl, serverOptions }: Omit<StartupToolsInput, 'toolIds'> & {
  options: RunToolHostOptions;
}): Pick<McpDelegatedToolsOptions, 'subscribeFederatedDescriptors'> {
  const subscribe = federatedIdsSource({ options, resolveBaseUrl, serverOptions });
  if (!subscribe) return {};
  return { subscribeFederatedDescriptors(install, signal) {
    let revision = 0;
    subscribe(async toolIds => {
      if (signal.aborted) return false;
      revision += 1;
      const current = revision;
      const batch = options.batchToolDescriptors === true && serverOptions.authHeaders !== undefined && toolIds.length > 0;
      let descriptors: readonly ToolDescriptor[];
      try {
        descriptors = toolIds.length ? await resolveStartupTools({ toolIds, resolveBaseUrl, serverOptions }, { batch, signal }) : [];
      } catch {
        // The admission snapshot is authoritative even if describing it fails.
        if (!signal.aborted && current === revision) await install([], { keepAdmitted: new Set(toolIds) });
        return false;
      }
      // A slower lookup must not reinstate a connection removed by a newer reload.
      if (!signal.aborted && current === revision) await install(descriptors);
      return true;
    }, signal);
  } };
}

type StartupToolsInput = {
  toolIds: readonly string[]; resolveBaseUrl: () => Promise<string>; serverOptions: McpToolServerOptions;
};

async function measureStartupTools(input: StartupToolsInput, { batch = false }: { batch?: boolean | undefined } = {}): Promise<readonly ToolDescriptor[]> {
  const trace = input.serverOptions.startupTrace;
  if (input.toolIds.length === 0) return [];
  trace?.({ name: 'mcp.descriptors', phase: 'start' });
  let count = 0;
  try {
    const descriptors = await resolveStartupTools(input, { batch: batch && input.serverOptions.authHeaders !== undefined });
    count = descriptors.length;
    return descriptors;
  } finally { trace?.({ name: 'mcp.descriptors', phase: 'end', count }); }
}

/** A malformed trusted relay flag must fail before a client receives a partially enabled surface. */
function relayForRun({ runId, nonce }: { runId: string; nonce: string | undefined }): McpMessageRelay | undefined {
  if (nonce === undefined) return undefined;
  if (!/^[a-f0-9]{48}$/u.test(nonce)) throw new Error('relay requires a 48-hex-character nonce');
  return { runId, nonce };
}

type DelegatedGatewayOptions = Pick<RunToolHostOptions, 'generateToolUseId' | 'delegatedToolTimeoutMs' | 'delegatedResultMarkers'>;

function buildTools({ runId, delegatedGatewayOptions, options }: {
  runId: string; delegatedGatewayOptions: DelegatedGatewayOptions; options: RunToolHostOptions;
}): readonly McpToolDef[] {
  const { activeContext, agentList, runManagement, componentCatalog } = options;
  const gatewayOptions = { ...delegatedGatewayOptions, compactInputSchema: true };
  return [
    ...(runManagement ? [startRunTool, getRunTool, cancelRunTool] : []),
    ...(activeContext ? [getActiveContextTool] : []),
    ...(agentList ? [listAgentsTool] : []),
    ...TOOL_CATALOG_TOOLS,
    ...(componentCatalog ? COMPONENT_CATALOG_TOOLS : []),
    createExecuteDelegatedToolTool({ runId }, gatewayOptions),
    // Hosted ALONGSIDE the unconstrained gateway, never instead of it. A client that gates on
    // `readOnlyHint: true` can now reach the read half of the catalog at all; every other client
    // sees both and picks by what its call actually does.
    createExecuteReadonlyDelegatedToolTool({ runId }, gatewayOptions),
    waitTool,
  ];
}

/**
 * Resolve each unique startup ID through the existing authenticated describe/publication owner.
 * The temporary descriptor list seeds M1's bounded exposure; it is not an execution catalog.
 * Failure aborts startup before any partially resolved list can reach the client.
 * @returns Authoritative descriptors; no daemon I/O when startup IDs are absent.
 * @throws The existing descriptor/daemon errors, reported by serve's stderr/exit boundary.
 * @complexity O(n + s) space/time plus n sequential bounded GETs for n unique IDs and s schema bytes.
 * The advertised batch route replaces those GETs for bearer-authenticated callbacks.
 */
async function resolveStartupTools({ toolIds, resolveBaseUrl, serverOptions }: StartupToolsInput,
  { batch = false, signal }: { batch?: boolean; signal?: AbortSignal } = {},
): Promise<readonly ToolDescriptor[]> {
  const ids = [...new Set(toolIds)];
  const ctx = {
    baseUrl: await resolveBaseUrl(),
    fetchImpl: serverOptions.fetchImpl ?? fetch,
    ...withoutUndefined({ source: { authHeaders: serverOptions.authHeaders, diagnosticToolIds: serverOptions.diagnosticToolIds, signal } }),
  };
  // Large legacy rosters still feed the same exposure budget. Choose the old route before I/O
  // when a roster cannot fit the batch contract, never retry after an auth or descriptor failure.
  if (batch && ids.length <= MAX_STARTUP_TOOL_DESCRIPTOR_BATCH) return fetchStartupToolDescriptors({ ids, ctx });
  const descriptors: ToolDescriptor[] = [];
  // Collection only: the exposure built later from `descriptors` decides what is published, and the
  // describe result this answers is discarded, so nothing here is promised to a caller.
  const publishTool = async ({ descriptor }: { descriptor: ToolDescriptor }): Promise<ToolPublication> => { descriptors.push(descriptor); return { skipped: 'not-found' }; };
  for (const id of ids) await describeToolTool.handler({ args: { id }, ctx: { ...ctx, publishTool } });
  return descriptors;
}

