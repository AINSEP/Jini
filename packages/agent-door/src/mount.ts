import { createPhoneBackend, createPhoneSession, type PhoneOptions } from './phone.js';
import { phoneTools } from './phone/tools.js';
import { readWithApprovals } from './read.js';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { randomUUID } from 'node:crypto';
import type { startMcpHttpToolServer, McpToolDef } from '@jini-ai/mcp';
import type { publishDoor } from '@jini-ai/sidecar';
import { approvalRouter } from './approvals.js';
import type { ApprovalSource, DoorChannel, DoorChat, DoorOperations, DoorRequest, DoorTool } from './contracts.js';

export type DoorTarget = Pick<DoorChannel, 'call' | 'close'>;
export interface DoorOptions {
  startMcpHttpToolServer: typeof startMcpHttpToolServer;
  publishDoor: typeof publishDoor;
  appId: string;
  dev: boolean;
  enabled?: boolean;
  target?: DoorTarget;
  approvals?: readonly ApprovalSource[];
  /** Off by default. Lets an agent answer owner approval cards during an isolated test. */
  allowAgentSelfApproval?: boolean;
  testProfile?: boolean;
  /** Supply the process environment at the host entry. Omission disables the door. */
  env?: Readonly<Record<string, string | undefined>>;
  chat?: DoorChat;
  phone?: PhoneOptions;
  audit?: (event: { tool: string; ok: boolean; durationMs: number }) => void;
}

const string = { type: 'string', minLength: 1 };
const position = { type: 'integer', minimum: 0 };

async function forward(target: DoorTarget, request: DoorRequest) {
  // Long polls are split into 250 ms reads. Leave headroom for the shim's 75 s deadline.
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Renderer call timed out'));
      controller.abort();
    }, 10000);
  });
  let reply;
  try {
    reply = await Promise.race([target.call(request, controller.signal), timeout]);
  } finally {
    clearTimeout(timer!);
  }
  if (reply.kind !== 'result' || reply.tool !== request.tool || reply.id !== request.id) {
    throw new Error('Renderer call failed');
  }
  return reply.output;
}

function defaultAudit(options: DoorOptions): NonNullable<DoorOptions['audit']> {
  // The shared logger projects meta fields, so only tool name, outcome and duration can reach the log.
  const logger = createConsoleLogger({ prefix: '[agent-door]' });
  return event => {
    if (options.env?.NODE_ENV !== 'production') logger.info({ message: 'audit' }, { meta: { ...event } });
  };
}

function isolatedProfile(options: DoorOptions) {
  return options.allowAgentSelfApproval ??
    (options.dev === true && (options.testProfile === true || options.env?.JINI_AGENT_DOOR_TEST_PROFILE === '1'));
}

function rendererSource(target: DoorTarget, isolated: boolean): ApprovalSource {
  return {
    source: 'renderer',
    async list() {
      const reply = await forward(target, { kind: 'call', id: randomUUID(), tool: 'approvals.list', input: {} });
      return reply as DoorOperations['approvals.list']['output'];
    },
    async answer(input) {
      const reply = await forward(target, { kind: 'call', id: randomUUID(), tool: 'approvals.answer', input, isolatedTest: isolated });
      return reply as DoorOperations['approvals.answer']['output'];
    },
  };
}

type RegisterDoorTool = <K extends DoorTool>(name: K, copy: Pick<McpToolDef, 'purpose' | 'description'>, properties: Record<string, object>,
    required: string[], local?: (input: DoorOperations[K]['input']) => Promise<DoorOperations[K]['output']>) => void;

function doorTools(options: DoorOptions, phone?: ReturnType<typeof createPhoneSession>) {
  const { chat, target } = options;
  const audit = options.audit ?? defaultAudit(options);
  const tools: McpToolDef[] = [];
  function register<K extends DoorTool>(name: K, copy: Pick<McpToolDef, 'purpose' | 'description'>, properties: Record<string, object>,
    required: string[], local?: (input: DoorOperations[K]['input']) => Promise<DoorOperations[K]['output']>) {
    tools.push({
      name, ...copy,
      inputSchema: { type: 'object', properties, required, additionalProperties: false },
      observeCall: ({ result, durationMs }) => audit({ tool: name, ok: !result.isError, durationMs }),
      // MCP validates the schema before entering this handler.
      handler: ({ args }) => local ? local(args as DoorOperations[K]['input'])
        : forward(target!, { kind: 'call', id: randomUUID(), tool: name, input: args } as DoorRequest),
    });
  }
  if (phone) tools.push(...phoneTools(phone, ({ name, result, durationMs }) =>
    audit({ tool: name, ok: !result.isError, durationMs })));
  const isolated = isolatedProfile(options);
  const sources = [...(options.approvals ?? [])];
  if (target) sources.push(rendererSource(target, isolated));
  const approvals = approvalRouter(sources, isolated, { maskAgentRefusals: true });
  registerApprovalTools(register, approvals);
  // Chat tools need a local adapter or a renderer to handle requests.
  if (chat || target) registerChatTools(register, options, sources.length ? [approvals] : []);
  return { tools, observeUnknownCall: (({ durationMs }) => audit({ tool: 'unknown', ok: false, durationMs })) satisfies NonNullable<McpToolDef['observeCall']> };
}

function registerApprovalTools(register: RegisterDoorTool, approvals: ReturnType<typeof approvalRouter>) {
  register('approvals.list',
    {
      purpose: 'List pending approval cards and their allowed decisions.',
      description: [
        'List pending approval cards and their allowed decisions.',
        'Use when: You need to inspect waiting approval prompts, their card IDs, allowed choices, checkboxIds, or humanOnly flags before answering or reporting them.',
        'Don\'t use when: You already have a card ID and want to submit a decision — use approvals.answer instead. To check chat output and whether a run is waiting on approval, use chat.read.',
        'Arguments: Optional runId (non-empty string) filters cards to that logical run; omit to list all pending cards across approval sources.',
        'Returns: Array of pending cards ({ id, source, choices, humanOnly, and optional title, runId, conversationId, expiresAt, checkboxIds }). Pass id and a valid choice to approvals.answer.',
        'Side effects: None — read-only (expired cards are pruned during listing).',
        'Fails when: Schema validation rejects an invalid or empty runId; forwarded renderer call throws Error (`Renderer call timed out` after 10s or `Renderer call failed`); an approval source throws.',
        'Keywords: approvals pending cards confirmation prompts review requests',
        'Example requests: "Are there any approval prompts waiting for me?", "Show pending confirmation cards for this run."',
      ].join('\n'),
    },
    { runId: string }, [],
    async ({ runId }) => (await approvals.list()).filter(card => runId === undefined || card.runId === runId));
  register('approvals.answer',
    {
      purpose: 'Answer a listed approval card once with a permitted decision and optional checkbox picks.',
      description: [
        'Answer a listed approval card once with a permitted decision and optional checkbox picks.',
        'Use when: You have a pending card ID and valid decision from approvals.list and are allowed to confirm or decline it.',
        'Don\'t use when: You do not yet have the card ID, choices, or checkboxIds — call approvals.list first. Do not use to cancel a running chat turn — use chat.stop instead.',
        'Arguments: id (required non-empty string from approvals.list) and decision (required non-empty string from the card\'s choices); optional picks (unique strings from the card\'s checkboxIds).',
        'Returns: { accepted } (boolean) — true if the card was claimed and answered; false if expired, already claimed or given invalid decision/picks. With self-approval testing disabled, humanOnly cards and unknown IDs return { accepted: false, code: "approval_self_response", message }. With testing enabled, unknown IDs return { accepted: false }.',
        'Side effects: Claims and resolves the pending approval card once, allowing or refusing the waiting action and retiring its display claim. Does not affect other cards.',
        'Fails when: Schema validation rejects missing/empty id or decision or duplicate picks; forwarded renderer call throws Error (`Renderer call timed out` after 10s or `Renderer call failed`); the approval source throws.',
        'Keywords: answer approval confirm card approve action decline prompt',
        'Example requests: "Approve the pending confirmation card.", "Decline that waiting approval prompt."',
      ].join('\n'),
    },
    { id: string, decision: string, picks: { type: 'array', items: string, uniqueItems: true } },
    ['id', 'decision'], input => approvals.answer(input));
}

function registerChatTools(register: RegisterDoorTool, { chat, target }: DoorOptions, approvals: ApprovalSource[]) {
  register('chat.list',
    {
      purpose: 'List available chat conversations and their active runs.',
      description: [
        'List available chat conversations and their active runs.',
        'Use when: You need existing conversationIds or active runIds and statuses before sending a prompt, reading output, or stopping a run.',
        'Don\'t use when: You want messages or events from a specific run — use chat.read instead. To start a new turn, use chat.send.',
        'Arguments: None ({}).',
        'Returns: Array of conversations ({ conversationId, activeRuns: [{ runId, attemptId?, status }] }). Pass runId to chat.read or chat.stop, or conversationId to chat.send.',
        'Side effects: None — read-only.',
        'Fails when: Schema validation rejects unexpected properties; forwarded renderer call throws Error (`Renderer call timed out` after 10s or `Renderer call failed`); the chat adapter throws.',
        'Keywords: list chats conversations active runs chat sessions',
        'Example requests: "Show all open conversations and running turns.", "What chat runs are active right now?"',
      ].join('\n'),
    },
    {}, [], chat && (() => chat.list()));
  register('chat.send',
    {
      purpose: 'Send a prompt to a conversation and return its logical run ID.',
      description: [
        'Send a prompt to a conversation and return its logical run ID.',
        'Use when: You want to submit a new user message to start a chat turn in a new or existing conversation.',
        'Don\'t use when: You want to read responses from an already-started run — use chat.read instead. To inspect existing conversations first, use chat.list.',
        'Arguments: text (required non-empty string prompt); optional conversationId (non-empty string from chat.list or a prior chat.send) to continue a thread; optional requestId (non-empty string). The session adapter reuses the receipt when the same ID, text, and conversation are sent again.',
        'Returns: { conversationId, runId }. Pass runId to chat.read to follow progress or chat.stop to cancel.',
        'Side effects: Creates or appends to a conversation and starts an assistant run. Does not wait for the run to finish.',
        'Fails when: Schema validation rejects missing/empty text or empty conversationId/requestId; forwarded renderer call throws Error (`Renderer call timed out` after 10s or `Renderer call failed`); the session adapter rejects blank text, a closed session, or a requestId reused for a different message.',
        'Keywords: send message start chat prompt assistant ask chat',
        'Example requests: "Send a message to the assistant asking for a status summary.", "Start a new chat turn with this prompt."',
      ].join('\n'),
    },
    { text: string, conversationId: string, requestId: string }, ['text'], chat && (input => chat.send(input)));
  register('chat.read',
    {
      purpose: 'Read new chat events after a cursor along with cumulative assistant text and settlement state.',
      description: [
        'Read new chat events after a cursor along with cumulative assistant text and settlement state.',
        'Use when: You want to poll or wait for output, status changes, pending approvals, or completion of a run started by chat.send or found via chat.list.',
        'Don\'t use when: You want to list conversations — use chat.list instead. To answer a pending approval card surfaced by pending: true, use approvals.list and approvals.answer.',
        'Arguments: runId (required non-empty string); optional cursor (integer >= 0, exclusive event position from a previous chat.read); optional waitMs (integer 0-60000 ms to wait for new events or pending approvals).',
        'Returns: { cursor, events, text, status, done, pending }. Only done: true establishes settlement; pending: true means an approval card is waiting; pass cursor on the next call to read incrementally.',
        'Side effects: None — read-only observation (when approval sources are configured, waits in slices up to 250 ms while checking them).',
        'Fails when: Schema validation rejects missing/empty runId, negative cursor, or waitMs above 60000; forwarded renderer call throws Error (`Renderer call timed out` after 10s or `Renderer call failed`); the session adapter throws Unknown run for an unknown runId or Invalid run cursor for an out-of-range cursor; an approval source may also fail.',
        'Keywords: read chat poll run assistant output check reply',
        'Example requests: "Check if the assistant finished replying.", "Read the latest output from that chat run."',
      ].join('\n'),
    },
    { runId: string, cursor: position, waitMs: { ...position, maximum: 60000 } }, ['runId'],
    input => readWithApprovals(args => chat ? chat.read(args) : forward(target!, {
      kind: 'call', id: randomUUID(), tool: 'chat.read', input: args,
    }) as Promise<DoorOperations['chat.read']['output']>, input, approvals));
  register('chat.stop',
    {
      purpose: 'Request cancellation of an active chat run.',
      description: [
        'Request cancellation of an active chat run.',
        'Use when: You want to stop an in-progress run identified by its runId from chat.send or chat.list.',
        'Don\'t use when: You want to decline an approval card without cancelling the run — use approvals.answer instead. To check whether a stopped run has settled, use chat.read.',
        'Arguments: runId (required non-empty string identifying the run to cancel).',
        'Returns: { status } with the run\'s resulting ChatTurnStatus.',
        'Side effects: Requests cancellation if the specified run is still active. Does not delete the conversation or earlier messages.',
        'Fails when: Schema validation rejects missing/empty runId; forwarded renderer call throws Error (`Renderer call timed out` after 10s or `Renderer call failed`); the chat adapter throws.',
        'Keywords: stop run cancel chat abort turn halt assistant',
        'Example requests: "Stop the current assistant run.", "Cancel that chat request."',
      ].join('\n'),
    },
    { runId: string }, ['runId'], chat && (input => chat.stop(input)));
}

function isEnabled(options: DoorOptions): boolean {
  const { env } = options;
  const optedIn = env && (env.JINI_AGENT_DOOR === '1' || (options.dev && env.NODE_ENV !== 'production'));
  return Boolean((options.enabled ?? options.dev) && optedIn);
}

function startPhone(options: DoorOptions) {
  const config = options.dev && options.env?.NODE_ENV !== 'production' ? options.phone : undefined;
  return config && createPhoneSession(config.backend ?? createPhoneBackend(config), config.idleMs);
}

/** An enabled mount owns its chat adapter and renderer channel until close. */
export async function mountAgentDoor(options: DoorOptions): Promise<{ close(): Promise<void> }> {
  if (!isEnabled(options)) return { async close() {} };
  const phone = startPhone(options);
  const server = await options.startMcpHttpToolServer({
    name: 'jini-agent-door', version: '1', resolveBaseUrl: () => 'http://127.0.0.1', ...doorTools(options, phone),
  }, { exactLoopbackHost: true });
  let unpublish: () => Promise<void>;
  try {
    unpublish = await options.publishDoor({ appId: options.appId, url: server.url, token: server.token });
  } catch (error) {
    await Promise.all([server.close({}), phone?.close()]);
    throw error;
  }
  async function shutdown() {
    const draining = server.close({});
    try {
      options.target?.close();
      options.chat?.close();
    } finally {
      await Promise.all([unpublish(), draining, phone?.close()]);
    }
  }
  let closing: Promise<void> | undefined;
  return { close: () => closing ??= shutdown() };
}
