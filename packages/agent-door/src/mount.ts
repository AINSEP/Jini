import { createPhoneBackend, createPhoneSession, type PhoneOptions } from './phone.js';
import { phoneTools } from './phone/tools.js';
import { readWithApprovals } from './read.js';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { randomUUID } from 'node:crypto';
import type { startMcpHttpToolServer, McpToolDef } from '@jini-ai/mcp';
import type { publishDoor } from '@jini-ai/sidecar';
import { mergeApprovalSources } from './approvals.js';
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

function doorTools(options: DoorOptions, phone?: ReturnType<typeof createPhoneSession>) {
  const { chat, target } = options;
  const audit = options.audit ?? defaultAudit(options);
  const tools: McpToolDef[] = [];
  function register<K extends DoorTool>(name: K, description: string, properties: Record<string, object>,
    required: string[], local?: (input: DoorOperations[K]['input']) => Promise<DoorOperations[K]['output']>) {
    tools.push({
      name, description,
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
  const approvals = mergeApprovalSources(sources, { allowAgentSelfApproval: isolated });
  register('approvals.list', 'List pending cards and their allowed decisions.', { runId: string }, [],
    async ({ runId }) => (await approvals.list()).filter(card => runId === undefined || card.runId === runId));
  register('approvals.answer', 'Answer a listed card once. Picks must be offered checkbox IDs.',
    { id: string, decision: string, picks: { type: 'array', items: string, uniqueItems: true } },
    ['id', 'decision'], input => approvals.answer(input));
  if (chat || target) {
    register('chat.list', 'List conversations and active runs.', {}, [], chat && (() => chat.list()));
    register('chat.send', 'Send a prompt and return a logical run ID.',
      { text: string, conversationId: string, requestId: string }, ['text'], chat && (input => chat.send(input)));
    register('chat.read', 'Read events after a cursor and cumulative text. Only done establishes settlement.',
      { runId: string, cursor: position, waitMs: { ...position, maximum: 60000 } }, ['runId'],
      input => readWithApprovals(args => chat ? chat.read(args) : forward(target!, {
        kind: 'call', id: randomUUID(), tool: 'chat.read', input: args,
      }) as Promise<DoorOperations['chat.read']['output']>, input, sources.length ? [approvals] : []));
    register('chat.stop', 'Request cancellation of a run.', { runId: string }, ['runId'], chat && (input => chat.stop(input)));
  }
  return { tools, observeUnknownCall: (({ durationMs }) => audit({ tool: 'unknown', ok: false, durationMs })) satisfies NonNullable<McpToolDef['observeCall']> };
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
