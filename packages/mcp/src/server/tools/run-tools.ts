/**
 * @module @jini-ai/mcp/server/tools/run-tools
 * Proxy tools for runs, active context and agent definitions. Each validates its arguments and
 * delegates a single request to daemon-client; target-route same-origin and bearer-auth gates
 * remain authoritative. See daemonCallOptions for shared auth and cancellation propagation.
 */
import { ToolInputError } from '@jini-ai/core';
import { getDaemonJson, postDaemonJson } from '../daemon-client.js';
import { daemonCallOptions, defineMcpTool, READ_ONLY_ANNOTATIONS, requireString, type McpToolDef } from '../tool-protocol.js';

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  idempotentHint: false,
  destructiveHint: false,
  openWorldHint: false,
} as const;

function optionalNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** `start_run` -> `POST /api/runs` (`packages/daemon/src/http/runs.ts`'s `runStartRoute`). */
const startRunToolPurpose = "Start a new agent run for a conversation or other work context.";
export const startRunTool: McpToolDef = defineMcpTool({
  name: 'start_run',
  purpose: startRunToolPurpose,
  description: [
    startRunToolPurpose,
    "Use when: You want an agent to begin a new run.",
    "Don't use when: You already started the run and need its progress. Use get_run.",
    "Arguments: Pass the context reference supplied by the app. Reuse the same idempotency key when retrying the same start.",
    "Returns: The run and whether it was newly started. Pass run.id to get_run to check progress.",
    "Side effects: Schedules a new run unless the request key already identifies one.",
    "Fails when: The context is missing, the request is refused, or the run service is unavailable.",
  ].join('\n'),
  inputExample: { contextRef: 'conversation-42' },
  metadata: { title: 'Start an agent run', search: { keywords: 'start launch agent run task new begin conversation job automation queue', queries: [
    "Start a new agent run for this conversation.",
    "Launch a new task with the agent I selected.",
    "Queue another run for this work context.",
  ] } },
  inputSchema: {
    type: 'object',
    properties: {
      contextRef: {
        type: 'string',
        description: 'Opaque caller-supplied identity the run belongs to. Required.',
      },
      agentId: {
        type: 'string',
        description: 'Which registered agent should drive this run. Optional; the host may default this.',
      },
      idempotencyKey: {
        type: 'string',
        description: 'Starting twice with the same key returns the original run instead of starting a second one. Optional.',
      },
    },
    required: ['contextRef'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, title: 'Start a run' },
  handler: async ({ args, ctx }) => {
    const contextRef = requireString({ value: args.contextRef, name: 'contextRef' });
    const body: Record<string, unknown> = { contextRef: contextRef };
    const agentId = optionalNonEmptyString(args.agentId);
    if (agentId !== undefined) body.agentId = agentId;
    const idempotencyKey = optionalNonEmptyString(args.idempotencyKey);
    if (idempotencyKey !== undefined) body.idempotencyKey = idempotencyKey;
    return postDaemonJson({ baseUrl: ctx.baseUrl, route: '/api/runs', body: body }, daemonCallOptions({ ctx }));
  },
});

/** `get_run` -> `GET /api/runs/:runId` (`packages/daemon/src/http/runs.ts`'s `runStatusRoute`). */
const getRunToolPurpose = "Check the current status of an existing agent run.";
export const getRunTool: McpToolDef = defineMcpTool({
  name: 'get_run',
  purpose: getRunToolPurpose,
  description: [
    getRunToolPurpose,
    "Use when: You need to know whether a run is queued, running, completed, failed, or cancelled.",
    "Don't use when: You want to stop the run. Use cancel_run.",
    "Arguments: Use the run id returned by start_run.",
    "Returns: The run record. Its state is one of queued|starting|running|succeeded|failed|cancelled.",
    "Side effects: Reads the run without changing it.",
    "Fails when: The run id is missing or unknown, access is refused, or the run service is unavailable.",
  ].join('\n'),
  inputExample: { runId: 'run-42' },
  metadata: { title: 'Check an agent run', search: { keywords: 'run status progress poll queued running completed succeeded failed cancelled check monitor', queries: [
    "Has the agent run finished yet?",
    "Check the current status of my queued run.",
    "See whether that run succeeded or failed.",
  ] } },
  inputSchema: {
    type: 'object',
    properties: {
      runId: { type: 'string', description: 'Run id returned by start_run.' },
    },
    required: ['runId'],
    additionalProperties: false,
  },
  annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Check a run' },
  handler: async ({ args, ctx }) => {
    const runId = requireString({ value: args.runId, name: 'runId' });
    return getDaemonJson({ baseUrl: ctx.baseUrl, route: `/api/runs/${encodeURIComponent(runId)}` }, daemonCallOptions({ ctx }));
  },
});

/** `cancel_run` -> `POST /api/runs/:runId/cancel` (`packages/daemon/src/http/runs.ts`'s `runCancelRoute`). */
const cancelRunToolPurpose = "Ask an active agent run to stop.";
export const cancelRunTool: McpToolDef = defineMcpTool({
  name: 'cancel_run',
  purpose: cancelRunToolPurpose,
  description: [
    cancelRunToolPurpose,
    "Use when: The user wants to stop a run already underway.",
    "Don't use when: You only need to check its progress. Use get_run.",
    "Arguments: Use the run id returned by start_run. Include a reason if it helps explain the cancellation.",
    "Returns: The run after the cancellation request.",
    "Side effects: Requests cancellation. A run that already ended stays as it was.",
    "Fails when: The run id is missing or unknown, access is refused, or the run service is unavailable.",
  ].join('\n'),
  inputExample: { runId: 'run-42', reason: 'Duplicate request' },
  metadata: { title: 'Cancel an agent run', search: { keywords: 'cancel stop abort interrupt terminate running job agent run reason end', queries: [
    "Stop the agent run that is still working.",
    "Cancel that in-progress job.",
    "Abort this run and give the reason as duplicate request.",
  ] } },
  inputSchema: {
    type: 'object',
    properties: {
      runId: { type: 'string', description: 'Run id returned by start_run.' },
      reason: { type: 'string', description: 'Optional human-readable cancellation reason.' },
    },
    required: ['runId'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, title: 'Cancel a run' },
  handler: async ({ args, ctx }) => {
    const runId = requireString({ value: args.runId, name: 'runId' });
    const body: Record<string, unknown> = {};
    const reason = optionalNonEmptyString(args.reason);
    if (reason !== undefined) body.reason = reason;
    return postDaemonJson({ baseUrl: ctx.baseUrl, route: `/api/runs/${encodeURIComponent(runId)}/cancel`, body: body }, daemonCallOptions({ ctx }));
  },
});

interface ActiveContextPayload {
  readonly active: boolean;
  readonly [key: string]: unknown;
}

/**
 * What a model is told when the host's daemon never mounted `GET /api/active` (a 404 — the route
 * itself has no 404 answer). Without it the model saw a bare "daemon 404 on ..." and, primed by this
 * tool's own description, reported "no pointer set / aged past the TTL" (a host product, 2026-09-16).
 */
const ACTIVE_CONTEXT_NOT_SUPPORTED =
  'get_active_context is not supported by this host: its daemon does not serve GET /api/active (HTTP 404). This is NOT the same as {active:false} — no focus is tracked through this tool here at all. Use any screen/page context the host put in your prompt, or ask the user.';

/** Reads `/api/active`, turning a 404 into {@link ACTIVE_CONTEXT_NOT_SUPPORTED}; every other failure is rethrown unchanged. */
async function fetchActiveContext(ctx: Parameters<McpToolDef['handler']>[0]['ctx']): Promise<ActiveContextPayload> {
  try {
    return await getDaemonJson<ActiveContextPayload>({ baseUrl: ctx.baseUrl, route: '/api/active' }, daemonCallOptions({ ctx }));
  } catch (err) {
    if ((err as { status?: unknown } | null)?.status === 404) throw new ToolInputError({ message: ACTIVE_CONTEXT_NOT_SUPPORTED });
    throw err;
  }
}

/** `get_active_context` -> `GET /api/active` (`packages/daemon/src/http/active-context.ts`'s `getActiveRoute`). */
const getActiveContextToolPurpose = "Find the resource or screen the current run is focused on.";
export const getActiveContextTool: McpToolDef = defineMcpTool({
  name: 'get_active_context',
  purpose: getActiveContextToolPurpose,
  description: [
    getActiveContextToolPurpose,
    "Use when: A task refers to the page or resource already in focus.",
    "Don't use when: You have the resource reference already. Pass it to the tool that handles that resource.",
    "Arguments: No arguments are needed. A recorded focus may expire after five minutes.",
    "Returns: The focused resource reference and any available detail, or active false if there is no current record.",
    "Side effects: Reads the current focus without changing it.",
    "Fails when: The app does not track focus through this tool or the focus service is unavailable.",
  ].join('\n'),
  inputExample: {},
  metadata: { title: 'Find the focused resource', search: { keywords: 'current focus active screen page resource context selection here open record', queries: [
    "What resource is the current run focused on?",
    "Which page was open for this run?",
    "What item does “this” refer to on the current screen?",
  ] } },
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { ...READ_ONLY_ANNOTATIONS, title: 'What is the caller focused on?' },
  handler: async ({ ctx }) => {
    const data = await fetchActiveContext(ctx);
    if (data.active !== true) {
      return {
        active: false,
        hint: 'No active resource is currently recorded, or the recorded one aged out (5-minute TTL). Pass an explicit resource reference to other tools instead of relying on this fallback.',
      };
    }
    return data;
  },
});

/** `list_agents` -> `GET /api/agents` (`packages/daemon/src/http/agents.ts`'s `agentListRoute`). */
const listAgentsToolPurpose = "List the agents registered to start new runs.";
export const listAgentsTool: McpToolDef = defineMcpTool({
  name: 'list_agents',
  purpose: listAgentsToolPurpose,
  description: [
    listAgentsToolPurpose,
    "Use when: You need an agent id to pass to start_run.",
    "Don't use when: You need to check whether a specific run has finished. Use get_run.",
    "Arguments: No arguments are needed.",
    "Returns: Agent ids and names. The list reports registration and does not check local installation.",
    "Side effects: Reads the agent list without starting a run.",
    "Fails when: Access is refused or the agent directory is unavailable.",
  ].join('\n'),
  inputExample: {},
  metadata: { title: 'List registered agents', search: { keywords: 'list agents available registered names ids choose runner options directory agent', queries: [
    "Which agents can I choose for a new run?",
    "List the names and ids of registered agents.",
    "Find the agent id to use when starting a run.",
  ] } },
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { ...READ_ONLY_ANNOTATIONS, title: 'List registered agents' },
  handler: async ({ ctx }) => getDaemonJson({ baseUrl: ctx.baseUrl, route: '/api/agents' }, daemonCallOptions({ ctx })),
});

/** The full set of kernel-run tool defs this package ships, ready to pass as `createMcpToolServer`'s `tools` option. */
export const RUN_TOOLS: readonly McpToolDef[] = [
  startRunTool,
  getRunTool,
  cancelRunTool,
  getActiveContextTool,
  listAgentsTool,
];
